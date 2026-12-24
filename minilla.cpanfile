# **CPAN の取り込み先が使う Minilla の版は、ここだけで決める（#25）。** 共通の publish-cpan.yml と、
# 取り込み先の PR の CI（`dist` のジョブ）の両方が、このファイルから入れる。別々に書くと、PR で確かめた
# ものと違う版でリリースの tarball を作りうる。
#
# 入れ方は `cpanm --installdeps --cpanfile minilla.cpanfile ./scripts/tagpr`。`--cpanfile` は最後の
# 引数のディレクトリから見た名前で書く（README の「The CPAN publish workflow」）。
#
# 版は手で上げる（Dependabot は CPAN を見ない）。`--skip-prepare` があるのは v3.2.0 から。
#
# tarball を作るのに要るもの（publish-cpan.yml は、これだけを入れる）
requires 'Minilla', '== v3.3.2';

# 生成物を作り直すのに要るもの（`verify-minil.pl`。`--with-develop` で入る）。
# 取り込み先の minil.toml の markdown_maker
on develop => sub {
    requires 'Pod::Markdown::Github', '== 0.04';
};
