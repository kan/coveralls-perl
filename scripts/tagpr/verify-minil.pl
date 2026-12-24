#!/usr/bin/env perl
# **Minilla の生成物が、元のファイルより古くなっていないかを確かめる（#25）。** CPAN の取り込み先の PR の
# CI（`dist` のジョブ）が、repo のルートで走らせる。
#
#     perl scripts/tagpr/verify-minil.pl
#
# 共通の publish-cpan.yml は `minil dist --skip-prepare` で、コミットされた README.md / META.json /
# Build.PL をそのまま tarball に入れる。`cpanfile` や POD を直して作り直し忘れると、古い依存の情報が
# そのまま CPAN に出るので、PR で落とす。
#
# `minil build` を走らせ、その前後の中身を比べる。比べる相手は git の HEAD ではなく走らせる前の
# ファイルなので、手元の未コミットの変更の上でも使える。作り直したものは作業ツリーに残る。
#
# **Node ではなく Perl で書く。** `dist` のジョブは perl のコンテナで動き、Node が無い。使うのは
# コアモジュールだけ。
use strict;
use warnings;
use File::Temp qw(tempdir);
use JSON::PP ();

# どれが要るかは minil.toml の module_maker で変わる。無いものは「無い」として比べる
my @generated = qw(README.md META.json Build.PL Makefile.PL);

# META.json のうち、元のファイルを直さなくても変わるもの
# - generated_by: Minilla の版（minilla.cpanfile の版を上げただけで変わる）
# - x_serialization_backend: JSON::PP の版
# - x_contributors: `git log` の作者。初めての人のコミットが入るだけで変わる
my @ignored = qw(generated_by x_serialization_backend x_contributors);

sub slurp {
    my ($path) = @_;
    return undef unless -e $path;
    open my $fh, '<:raw', $path or die "Cannot read $path: $!\n";
    local $/;
    return scalar <$fh> // '';
}

# 比べる形にする。META.json は、比べないキーを除いてキーの順をそろえる。
# JSON として読めないものは、そのまま比べる（`minil build` が作り直すので、違いとして出る）
sub comparable {
    my ($path, $content) = @_;
    return $content if !defined $content || $path ne 'META.json';
    my $meta = eval { JSON::PP->new->utf8->decode($content) };
    return $content if ref $meta ne 'HASH';
    delete @{$meta}{@ignored};
    return JSON::PP->new->utf8->canonical->pretty->encode($meta);
}

die "usage: verify-minil.pl (no arguments)\n" if @ARGV;
die "minil.toml is not here: run this at the root of a repository that uses Minilla\n" unless -e 'minil.toml';

my %before = map { $_ => comparable($_, slurp($_)) } @generated;

system('minil', 'build') == 0
    or die $? == -1 ? "Cannot run minil: $!\n" : "minil build failed\n";

my $dir = tempdir(CLEANUP => 1);
my @stale;
for my $path (@generated) {
    my ($old, $new) = ($before{$path}, comparable($path, slurp($path)));
    next if !defined $old && !defined $new;
    next if defined $old && defined $new && $old eq $new;
    push @stale, $path;
    for (['old', $old], ['new', $new]) {
        my ($name, $content) = @$_;
        open my $fh, '>:raw', "$dir/$name" or die "Cannot write $dir/$name: $!\n";
        print {$fh} $content // '';
        close $fh or die "Cannot write $dir/$name: $!\n";
    }
    # diff は違いがあると 1 で終わる。見せるだけなので、終了コードは見ない
    system('diff', '-u', '-L', "$path (committed)", '-L', "$path (made by minil build)", "$dir/old", "$dir/new");
}

if (@stale) {
    die sprintf "%s out of date. Run `minil build` and commit %s in the same pull request: "
        . "the release puts the committed files in the tarball as they are\n",
        join(', ', @stale) . (@stale == 1 ? ' is' : ' are'), @stale == 1 ? 'it' : 'them';
}
print "The files made by Minilla are up to date\n";
