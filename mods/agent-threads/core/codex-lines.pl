# agent-threads: the line filters for a Codex rollout, before jq parses anything, and the one
# place that says whether a command failed. server/codexlines.js is the same in JavaScript, for a
# machine without perl: a change here needs the same change there (test/codex-exit.test.js).
#
#   perl codex-lines.pl pre <reasoning>   extract.sh: the list
#   perl codex-lines.pl pick              calls.sh: the opened call, for the ids in IDS
#
# Codex's exec tool runs a script that can run several commands and prints what the script chose
# to print, so its text does not say whether a command failed. Each command that ends writes a
# CommandExecution line with its own exit code. It names no call: it belongs to the newest call
# still open whose tool runs commands, and with none open to no call (a command left running).
# A call with such lines failed when one of its commands did, or when the output starts with
# the tool's own word that the script failed or was stopped. A call without them goes by the
# pattern over its output.
use strict;
use warnings;
no warnings "regexp";

# The tools that run commands, or wait for a script that does. core/ran.js has the same list.
my $RUNS = qr/^(?:exec|wait|shell|shell_command|exec_command|write_stdin|local_shell)$/;

# A search that found nothing and a comparison that found a difference end with 1, and nothing
# broke. Only these commands are let off, and only that code.
my $LOOKS = qr/^(?:e|f|z|u)?grep$|^(?:rg|ag|ack|diff|cmp)$/;
# May stand before one in a chain (cd src && rg x): they do not end with 1 (cd says so when it does).
my $PLAIN = qr/^(?:cd|pwd|echo|printf|true|:)$/;

# The commands of a shell text, each with what stands before it (&& || | ;). Nothing where that
# is not sure: a here-document, a backtick, a quote or a bracket with no end.
sub commands {
  my ($s) = @_;
  my (@all, $depth);
  my ($now, $by) = ("", ";");
  $depth = 0;
  my $end = sub {
    my ($next) = @_;
    return if $now !~ /\S/;
    push @all, [$by, $now];
    ($now, $by) = ("", $next);
  };
  pos($s) = 0;
  while (pos($s) < length $s) {
    if ($s =~ /\G\\\n/gc) { $now .= " " }
    elsif ($s =~ /\G\\[^\n]/gc) { $now .= "_" }
    elsif ($s =~ /\G'[^']*'/gc || $s =~ /\G"(?:[^"\\]|\\[\s\S])*"/gc) { $now .= substr($s, $-[0], $+[0] - $-[0]) }
    elsif ($s =~ /\G(?:<<|[`'"\\])/gc) { return }
    elsif ($s =~ /\G(?:[<>]&|&>)/gc) { $now .= ">" }
    elsif ($now =~ /(?:^|\s)$/ && $s =~ /\G#[^\n]*/gc) { }
    elsif ($s =~ /\G\(/gc) { $depth++; $now .= "(" }
    elsif ($s =~ /\G\)/gc) { return if --$depth < 0; $now .= ")" }
    elsif ($s =~ /\G(&&|\|\||\|&?|[;&\n])/gc) {
      my $c = $1;
      if ($depth) { $now .= " " } else { $end->($c eq "&&" || $c eq "||" ? $c : $c =~ /^\|/ ? "|" : ";") }
    }
    else { $s =~ /\G(?:[^\\'"`()<>&|;\n#]+|[\s\S])/gc; $now .= substr($s, $-[0], $+[0] - $-[0]) }
  }
  return if $depth;
  $end->(";");
  return @all;
}
# A command's name: past the values set for it, without its folder, and git's own command with it.
sub name {
  my ($c) = @_;
  $c =~ s/^\s+//;
  1 while $c =~ s/^[A-Za-z_]\w*=(?:'[^']*'|"[^"\$]*"|[^\s'"\$()])*\s+//;
  $c =~ s/^command\s+(?!-)//;
  my ($w) = $c =~ /^(\S+)/ or return "";
  $w =~ s/.*\///;
  if ($w eq "git") {
    my ($g) = $c =~ /^\S+\s+(?:-[cC]\s+\S+\s+|--no-pager\s+)*(\S+)/;
    $w = defined $g && $g eq "grep" ? "grep" : defined $g && $g eq "diff" ? "diff" : "git";
  }
  return $w;
}
# Whether a shell text that ended with 1 did so by a search or a comparison: the command that
# gave the code is one, and so is, or is plain, every other that could have given it.
sub looked {
  my ($s, $line) = @_;
  my @all = commands($s) or return 0;
  my @names = map { name($_->[1]) } @all;
  return 0 if grep { /^(?:exit|return|exec)$/ } @names;
  # A trap that ends the shell itself gives a code of its own.
  return 0 if grep { $names[$_] eq "trap" && $all[$_][1] =~ /\b(?:exit|return)\b/ } 0 .. $#all;
  my @by;
  # A shell told to stop at the first failure can have ended at any of them.
  if ($s =~ /\bset\s+(?:[-+]\w+\s+)*-\w*e|errexit|pipefail/) { @by = grep { $_ ne "set" } @names }
  else {
    my $i = $#all;
    while (1) {
      push @by, $names[$i];
      $i-- while $all[$i][0] eq "|";
      last if $all[$i][0] ne "&&" || $i == 0;
      $i--;
    }
  }
  return 0 if !@by || $names[-1] !~ $LOOKS;
  return 0 if grep { $_ !~ $LOOKS && $_ !~ $PLAIN } @by;
  # cd could not go there: the search never ran.
  return 0 if grep({ $_ eq "cd" } @by) && $line =~ /\bcd:(?:\d+:)? /;
  # The shell itself refused: a pattern that matches no file (zsh), a file it could not open.
  return 0 if $line =~ /(?:"|\\n)(?:[^"\\ ]*\/)?(?:ba|z|da)?sh:(?:\d+:| line \d+:| \d+:)/;
  return 1;
}
# The text between a JSON string's quotes, as far as commands needs it.
sub plain {
  my ($t) = @_;
  my %is = (n => "\n", '"' => '"', "\\" => "\\", "/" => "/");
  $t =~ s{\\(?:u[0-9A-Fa-f]{4}|(.))}{defined $1 ? $is{$1} // " " : "?"}ge;
  return $t;
}
# Whether the command of a CommandExecution line failed. A quote inside a string is escaped, so
# the patterns only match keys.
sub failed {
  my ($line) = @_;
  my ($code) = $line =~ /"exit_code":(-?\d+)/;
  if (!defined $code) { return $line =~ /"status":"completed"/ ? 0 : 1 }
  return 0 if $code == 0;
  return 1 if $code != 1;
  my ($text) = $line =~ /"command":\["[^"\\]*","-l?c","((?:[^"\\]++|\\.)*+)"\]/;
  return defined $text && looked(plain($text), $line) ? 0 : 1;
}
sub ended { return $_[0] =~ /"type":"CommandExecution"/ && $_[0] =~ /"type":"item_completed"/ }
# The tool's own word at the output's start: the script failed, or was stopped.
sub stopped { return $_[0] =~ /"output":(?:\[\{"type":"input_text","text":)?"(?:Script failed|aborted)/ }

my $mode = shift @ARGV;
if ($mode eq "pre") {
  my $keep = shift @ARGV;
  my $from = $ENV{THREADS_FROM_ORDINAL};
  $from = undef unless defined $from && $from =~ /^\d+$/;
  # What the last printed line said of a command: one more that says no more is left out.
  my $said;
  while (<STDIN>) {
    next if defined $from && (!/^\{"timestamp":"[^"\\]{0,40}","ordinal":(\d+)/ || $1 < $from);
    if (/"type":"(?:function_call_output|custom_tool_call_output)"/) {
      my ($id) = /"call_id":"([0-9A-Za-z_.:|-]{1,200})"/; next unless defined $id;
      my ($ts) = /^\{"timestamp":"([^"\\]{1,40})"/;
      my $w = substr($_, 0, 4096) . substr($_, -1024);
      my $f = $w =~ /\\"exit_code\\":-?[1-9]|"exit_code":-?[1-9]|\\"success\\":false|(?:^|\\n|")(?:Script failed|aborted|Process exited with code [1-9]|Exit code: [1-9])|tool failed/ ? "true" : "false";
      my $s = stopped($w) ? ',"s":true' : "";
      printf qq({"type":"_x","timestamp":%s,"payload":{"call_id":"%s","f":%s%s}}\n), defined $ts ? qq("$ts") : "null", $id, $f, $s;
      $said = undef;
      next;
    }
    if (ended($_)) {
      my $f = failed($_);
      next if defined $said && $said >= $f;
      $said = $f;
      print '{"type":"_y","payload":{"f":', ($f ? "true" : "false"), "}}\n";
      next;
    }
    next if /"type":"(?:session_meta|world_state|token_usage_record|Reasoning|CommandExecution|FileChange|McpToolCall|DynamicToolCall|Extension|SubAgentActivity|CollabAgentToolCall|ImageView|WebSearch|FunctionCallOutput|ContextCompaction)"/ || (!$keep && /"type":"reasoning"/);
    $said = undef;
    print;
  }
} else {
  # The lines that name one of the ids. An output whose call ran commands goes on inside a "_o"
  # line that says whether the call failed.
  my $re = join "|", map { quotemeta } split " ", $ENV{IDS} // "";
  $re = qr/$re/;
  my $max = $ENV{THREADS_LINE_MAX} || 9e18;
  my (@open, %ran);
  while (<STDIN>) {
    next if length($_) > $max;
    if (ended($_)) {
      $ran{$open[-1]} = ($ran{$open[-1]} || failed($_)) ? 1 : 0 if @open;
      next;
    }
    if (/"type":"response_item"/ && /"type":"(?:(function_call|custom_tool_call)|(local_shell_call)|(?:function|custom_tool)_call_output)"/) {
      my ($call, $shell) = ($1, $2);
      my ($id) = /"call_id":"([0-9A-Za-z_.:|-]{1,200})"/;
      if (defined $id && ($call || $shell)) {
        push @open, $id if $shell || (/"name":"([^"\\]*)"/ && $1 =~ $RUNS);
      } elsif (defined $id) {
        @open = grep { $_ ne $id } @open;
        my $ran = delete $ran{$id};
        if (defined $ran && /$re/) {
          my $f = $ran || stopped(substr($_, 0, 4096)) ? "true" : "false";
          s/[\r\n]+\z//;
          print qq({"type":"_o","f":$f,"l":$_}\n);
          next;
        }
      }
    }
    print if /$re/;
  }
}
