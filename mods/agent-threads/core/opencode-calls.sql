-- agent-threads: one step group's calls from OpenCode 1.x's part table (opencode.sh calls), for
-- level 3. Bound by the caller: :sid the session, :ids a JSON array of call ids. Prints each
-- call's input and output as calls.sh does. Selects named fields only.
-- With :args 1 (the ATIF export) each call's whole input is printed too: an object as it is, and
-- any other value as unread. A call with no input, or a null one, prints no such line.
-- A call failed when its status is error (the tool itself failed), or when a shell call (bash or
-- shell) completed with an exit code other than 0 (state.metadata.exit: the shell tool, "bash",
-- completes whatever its command exits with). Any other named tool is read by its status alone,
-- even with an exit code in its metadata. A completed call with no tool name and an exit code
-- may be the shell or not, so it leaves err null. A shell call that completed with no exit
-- code (null after an abort or a timeout) leaves err null: unknown, not false.
-- A completed call's text is its output only.
-- A time counts when it is a number above 0, and an end only when it is not before the start.
with want as (select value id from json_each(:ids)),
c as (
  select json_extract(p.data,'$.callID') id, json_extract(p.data,'$.tool') tool, json_extract(p.data,'$.state') st
  from part p
  where p.session_id = :sid and json_extract(p.data,'$.type') = 'tool'
    and json_extract(p.data,'$.callID') in (select id from want)),
t as (
  select id, tool, st, json_extract(st,'$.status') status,
    case when json_type(st,'$.time.start') in ('integer','real') and json_extract(st,'$.time.start') > 0
      then json_extract(st,'$.time.start') end t0
  from c),
o as (
  select id, tool, st, status, t0,
    case when json_type(st,'$.time.end') in ('integer','real') and json_extract(st,'$.time.end') > 0
      and (t0 is null or json_extract(st,'$.time.end') >= t0) then json_extract(st,'$.time.end') end t1,
    case when status = 'completed' then coalesce(json_extract(st,'$.output'), '')
      else coalesce(json_extract(st,'$.output'), json_extract(st,'$.error'), '') end txt,
    case when status = 'error' then 'true'
      when coalesce(tool, '') = '' and json_type(st,'$.metadata.exit') in ('integer','real') then 'null'
      when coalesce(tool, '') not in ('bash','shell') then 'false'
      when json_type(st,'$.metadata.exit') in ('integer','real') then case when json_extract(st,'$.metadata.exit') <> 0 then 'true' else 'false' end
      else 'null' end failed
  from t)
select json_object('id', id, 'k', 'in',
  'ts', case when t0 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', t0 / 1000.0, 'unixepoch') end,
  'in', substr(coalesce(json_extract(st,'$.input.command'), json_extract(st,'$.input.filePath'),
    json_extract(st,'$.input.path'), json_extract(st,'$.input.pattern'), json_extract(st,'$.input.url'),
    json_extract(st,'$.input.query'), json_extract(st,'$.input.description'), json_extract(st,'$.input.name'),
    json_extract(st,'$.input'), ''), 1, 400))
from o
union all
select case when json_type(st,'$.input') = 'object'
    then json_object('id', id, 'k', 'args', 'args', json_extract(st,'$.input'))
    else json_object('id', id, 'k', 'args', 'unread', json('true')) end
from o where :args = 1 and json_type(st,'$.input') <> 'null'
union all
-- A result that fills the panel's 24 KB also has its whole length (calls.sh outmore).
-- SQLite stops at a NUL, in length() as in a text it prints, so a result with one gives no length.
-- Before 3.45 (3.40.1, Debian 12's) json_extract already ends the text there, so the NUL is looked
-- for as st's JSON writes it too. Those same six characters written out in st also give no
-- length, so a result that only just fills the panel is then taken for a cut one.
select json_patch(json_object('id', id, 'k', 'out',
  'ts', case when t1 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', t1 / 1000.0, 'unixepoch') end,
  'err', json(failed),
  'out', substr(txt, 1 + :off, :cap) || case when :mark = 1 and length(txt) > :cap then char(10) || char(10) || '… (cut at 4,194,304 characters of ' || length(txt) || ')' else '' end, 'lines', length(txt) - length(replace(txt, char(10), '')) + 1,
  'ms', case when t0 is null or t1 is null then null else t1 - t0 end),
  case when :cap = 24576 and length(txt) >= :cap and not instr(txt, char(0)) and not instr(st, '\u0000') then json_object('chars', length(txt)) else '{}' end)
from o where status in ('completed', 'error') and :page = 0
union all
-- A page of the result (calls.sh --page out): the same line, and the result's whole length.
select json_object('id', id, 'k', 'out',
  'ts', case when t1 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', t1 / 1000.0, 'unixepoch') end,
  'err', json(failed),
  'out', substr(txt, 1 + :off, :cap), 'lines', length(txt) - length(replace(txt, char(10), '')) + 1,
  'ms', case when t0 is null or t1 is null then null else t1 - t0 end,
  'chars', length(txt))
from o where status in ('completed', 'error') and :page = 1;
