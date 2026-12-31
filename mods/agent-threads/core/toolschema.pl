# agent-threads: the lines of a transcript that core/toolschema.sh needs for one call, in the
# file's order: the lines that can be the call, and of the lines that hold tool definitions those
# near it that name its tool. A long Claude Code session has hundreds of definition lines of up to
# 250 KB, and jq took 5 s over them; this is one pass over the file (about 0.5 s for 370 MB). It
# only leaves lines out: which line is the call and which definition counts is the jq program's to say.
#
# Of Codex's lines each one that names the tool is given: a session has a few, and which of them
# counts hangs on the tool's namespace. Of Claude Code's the newest KEEP of each kind before the
# call and the first KEEP after it that have the tool's description beside its name, and up to MORE
# that only name it, or that name an agentId too (a subagent's own, or a schema that has the word).
# A line is told by its marks as the agents write them, unescaped, so text that quotes one is not
# taken for one. A line cut off in its middle is no definition.
# Usage: IDS="<marks of a definition line>" perl toolschema.pl <file> <call id>
use strict;
use warnings;
use constant { KEEP => 4, MORE => 40 };
my ($file, $id) = @ARGV;
open(my $in, "<", $file) or exit 3;
binmode $in;
binmode STDOUT;
my $marks = join "|", map { quotemeta } split " ", $ENV{IDS};
$marks = qr/($marks)/;
my $call = qr/"(?:id|call_id)":"\Q$id\E"/;
my $name = qr/"name":"(?:[^"\\]|\\.)*"/;
my (@defs, %names, %after, %want);
# Whether line $$t, a definition line of $kind, is one to give for name $n, counted in %$had.
sub takes {
  my ($t, $kind, $n, $had) = @_;
  return 0 if index($$t, $n) < 0;
  return 1 if $kind =~ /additional_tools/;
  my $sure = $$t =~ /\Q$n\E,"description":/ && index($$t, '"agentId":"') < 0;
  return $sure ? $had->{"$kind $n"}++ < KEEP : $had->{"$kind $n ."}++ < MORE;
}
my $at = 0;
while (my $l = <$in>) {
  my $from = $at;
  $at += length $l;
  # A Codex compaction only repeats old definitions inside its history.
  if ($l =~ $marks) {
    my $kind = $1;
    if ($l =~ /\}\s*\z/ && substr($l, 0, 200) !~ /"type":"compacted"/) {
      for my $n (keys %names) { $want{$from} = 1 if takes(\$l, $kind, $n, \%after); }
      push @defs, [$from, $kind];
    }
  }
  # A call's own input can hold a mark, so a definition line can be the call too.
  next if index($l, $id) < 0 || $l !~ $call || $l !~ /"(?:tool_use|\w+_call)"/;
  $want{$from} = 1;
  # The name beside the id, as Claude Code writes it, else the line's first ones.
  my @found = $l =~ /"id":"\Q$id\E",($name)/g;
  @found = $l =~ /($name)/g if !@found;
  splice(@found, 20) if @found > 20;
  my %new = map { $_ => 1 } grep { !$names{$_} } @found;
  next if !%new;
  # Back through the definition lines, the newest first.
  my %have;
  for my $d (reverse @defs) {
    seek($in, $d->[0], 0) or exit 3;
    my $t = <$in>;
    for my $n (keys %new) { $want{$d->[0]} = 1 if takes(\$t, $d->[1], $n, \%have); }
  }
  seek($in, $at, 0) or exit 3;
  $names{$_} = 1 for keys %new;
}
my $h = qr/[0-9a-fA-F]{2}/;
for my $o (sort { $a <=> $b } keys %want) {
  seek($in, $o, 0) or exit 3;
  my $l = <$in>;
  # Half of a surrogate pair (a text cut inside an emoji) becomes U+FFFD: jq reads no line with one.
  $l =~ s/(\\u[dD][89abAB]$h\\u[dD][c-fC-F]$h|\\[^u]|\\u(?![dD][89a-fA-F]))|\\u[dD][89a-fA-F]$h/defined $1 ? $1 : "\\ufffd"/ge
    if $l =~ /\\u[dD][89a-fA-F]/;
  print $l;
}
