#!/usr/bin/env bash
# goxz でリリースのアーカイブを dist/ に作り、dist/checksums.txt に一覧を書く（#26）。Go の取り込み先の
# repo のルートで走らせる。
#
#     bash scripts/tagpr/build-goxz.sh vX.Y.Z
#
# 呼ぶのは、共通の build-go.yml（`tools/release/goxz.args` がある repo）と、取り込み先の PR の CI。
# 同じスクリプトで作るので、設定の間違いはタグを打つ前に PR で落ちる（goxz には、GoReleaser の
# `goreleaser check` に当たる検査が無い）。
#
# `tools/release/goxz.args` は 1 行が goxz の 1 回分の引数（空白区切り。クォートは使えない）。空行と
# `#` で始まる行は読まない。goxz は 1 回で 1 種類のアーカイブしか作らないので、別のアーカイブに
# 分けるもの（hokora と hokora-client）は行を分ける。
#
# **Node ではなく bash で書く。** build-go.yml の build のジョブは attestation に署名できるので、
# 走らせるものを増やさない（setup-node を足さない）。
set -euo pipefail
export LC_ALL=C

conf=tools/release/goxz.args

fail() {
  echo "$1" >&2
  exit 1
}

[ $# -eq 1 ] || fail "usage: build-goxz.sh vX.Y.Z"
[[ $1 =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || fail "not a version: $1"
version="${1#v}"

[ -f "$conf" ] || fail "$conf is not here: run this at the root of a repository that builds with goxz"
for file in .goreleaser.yaml .goreleaser.yml; do
  [ ! -e "$file" ] || fail "both $conf and $file are here: remove the one that is not used"
done
# Go はバイナリに、作業ツリーに変更があったかも埋め込む。dist/ が追跡外のファイルとして見えると、
# リリースしたものが「変更あり」になる
git check-ignore -q dist/checksums.txt || fail "dist/ is not in .gitignore: the binaries would be marked as built from a modified tree"

# goxz は CGO_ENABLED を設定しない
export CGO_ENABLED=0
go mod download
go mod verify

rm -rf dist
mkdir dist
lists=()
while read -r -a args || [ ${#args[@]} -gt 0 ]; do
  [ ${#args[@]} -gt 0 ] || continue
  [[ ${args[0]} != '#'* ]] || continue

  include=
  package=
  for ((i = 0; i < ${#args[@]}; i++)); do
    arg="${args[$i]}"
    # **goxz は最初のパッケージより後をすべてパッケージとして扱い、バイナリの名前をパスの最後の部分から
    # 決める。** 後ろに書いた flag や `./cmd/...` は、エラーにならず `-trimpath` や `...` という名前の
    # バイナリになる
    if [ -n "$package" ] || [[ $arg == . || $arg == ./* ]]; then
      [[ $arg == . || $arg == ./* ]] || fail "$conf: $arg is after a package: put the flags first, and write packages as . or ./path"
      [[ $arg != *...* ]] || fail "$conf: $arg is a pattern: name each package"
      package="$arg"
      continue
    fi
    # flag は `-d`、`--d`、`-d=x` のどれでも書ける
    flag="${arg%%=*}"
    case "${flag/#--/-}" in
      -pv | -d | -C | -checksum) fail "$conf: $arg is set by build-goxz.sh" ;;
      # Windows でも .exe が付かなくなる
      -o) fail "$conf: -o is not supported: it drops .exe on Windows" ;;
      -include)
        if [[ $arg == *=* ]]; then
          include="${arg#*=}"
        else
          # 値は `./` で始まっていてもパッケージではないので、読み飛ばす
          i=$((i + 1))
          include="${args[$i]:-}"
        fi
        ;;
    esac
  done
  [ -n "$package" ] || fail "$conf: no package in: ${args[*]} (write it as . or ./path, after the flags)"
  # goxz は `-include` に当たるファイルが無くても落ちない。NOTICE などが抜けたまま出るのを防ぐ
  IFS=, read -r -a patterns <<< "$include"
  for pattern in "${patterns[@]}"; do
    compgen -G "$pattern" > /dev/null || fail "$conf: -include $pattern matches no file"
  done

  list="checksums-${#lists[@]}.txt"
  # 行に書いたものが後に来るので、-build-ldflags は行で上書きできる
  go tool -modfile=tools/release/go.mod goxz \
    -pv "$version" -d dist -checksum="$list" -build-ldflags '-s -w' "${args[@]}"
  lists+=("dist/$list")
done < "$conf"
[ ${#lists[@]} -gt 0 ] || fail "$conf has no arguments for goxz"

# goxz の一覧は、その回に作ったものだけを載せる
sort -k 2 "${lists[@]}" > dist/checksums.txt
rm -- "${lists[@]}"
twice="$(awk '{print $2}' dist/checksums.txt | uniq -d)"
[ -z "$twice" ] || fail "$conf: two lines make the same archive: $twice"
# 載せた後に、別の行のアーカイブが上書きしていないことも確かめる
(cd dist && sha256sum --check --strict checksums.txt)
