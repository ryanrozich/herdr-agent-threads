-- agent-threads: one step group's calls from OpenCode 2.x's session_message and session_part
-- tables (opencode.sh calls), for level 3: the tool parts of a reply. Bound by the caller:
-- :sid the session, :ids a JSON array of call ids. Prints each call's input and output as
-- calls.sh does. Selects named fields only.
-- With :args 1 (the ATIF export) each call's whole input is printed too: an object as it is, and
-- any other value as unread. A call with no input, or a null one, prints no such line.
-- A call failed when its status is error (the tool itself failed), or when a shell call (bash or
-- shell) completed with an exit code other than 0 (state.metadata.exit: the shell tool, "shell",
-- completes whatever its command exits with). Any other named tool is read by its status alone,
-- even with an exit code in its metadata. A completed call with no tool name and an exit code
-- may be the shell or not, so it leaves err null. A shell call that completed with no exit
-- code (a signal or a lost process) leaves err null: unknown, not false.
-- A completed call's text is its content only.
-- A call starts when it ran (time.ran), else when the model began to write it (time.created).
-- A time counts when it is a number above 0, and an end only when it is not before the start.
with want as (select value id from json_each(:ids)),
-- From 2.4 a call is a row of session_part, before that an item of its message's content.
c as (
  select json_extract(p.data,'$.id') id, p.data v
  from session_part p
  where p.session_id = :sid and p.type = 'tool' and json_extract(p.data,'$.id') in (select id from want)
  union all
  select json_extract(x.value,'$.id') id, x.value v
  from session_message m, json_each(m.data,'$.content') x
  where m.session_id = :sid and m.type = 'assistant' and json_extract(x.value,'$.type') = 'tool'
    and json_extract(x.value,'$.id') in (select id from want)
  union all
  -- A shell command the person typed after "!", by its row's id.
  select m.id, json_object('name', 'shell', 'time', json_extract(m.data,'$.time'), 'state', json_object(
    'status', case json_extract(m.data,'$.status') when 'running' then 'running' else 'completed' end,
    'input', json_object('command', json_extract(m.data,'$.command')),
    'content', json_array(json_object('type', 'text', 'text', json_extract(m.data,'$.output.output'))),
    'metadata', json_object('exit', json_extract(m.data,'$.exit'))))
  from session_message m where m.id in (select id from want) and m.session_id = :sid and m.type = 'shell'),
t as (
  select id, v, json_extract(v,'$.name') tool, json_extract(v,'$.state.status') status,
    (select group_concat(json_extract(t.value,'$.text'), char(10)) from json_each(json_extract(v,'$.state.content')) t
      where json_extract(t.value,'$.type') = 'text') content,
    coalesce(case when json_type(v,'$.time.ran') in ('integer','real') and json_extract(v,'$.time.ran') > 0 then json_extract(v,'$.time.ran') end,
      case when json_type(v,'$.time.created') in ('integer','real') and json_extract(v,'$.time.created') > 0 then json_extract(v,'$.time.created') end) t0
  from c),
o as (
  select id, v, status, t0,
    case when json_type(v,'$.time.completed') in ('integer','real') and json_extract(v,'$.time.completed') > 0
      and (t0 is null or json_extract(v,'$.time.completed') >= t0) then json_extract(v,'$.time.completed') end t1,
    case when status = 'completed' then coalesce(content, '')
      else coalesce(content, json_extract(v,'$.state.error.message'), '') end txt,
    case when status = 'error' then 'true'
      when coalesce(tool, '') = '' and json_type(v,'$.state.metadata.exit') in ('integer','real') then 'null'
      when coalesce(tool, '') not in ('bash','shell') then 'false'
      when json_type(v,'$.state.metadata.exit') in ('integer','real') then case when json_extract(v,'$.state.metadata.exit') <> 0 then 'true' else 'false' end
      else 'null' end failed
  from t)
select json_object('id', id, 'k', 'in',
  'ts', case when t0 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', t0 / 1000.0, 'unixepoch') end,
  'in', substr(coalesce(json_extract(v,'$.state.input.command'), json_extract(v,'$.state.input.filePath'),
    json_extract(v,'$.state.input.path'), json_extract(v,'$.state.input.pattern'), json_extract(v,'$.state.input.url'),
    json_extract(v,'$.state.input.query'), json_extract(v,'$.state.input.description'), json_extract(v,'$.state.input.name'),
    json_extract(v,'$.state.input'), ''), 1, 400))
from o
union all
select case when json_type(v,'$.state.input') = 'object'
    then json_object('id', id, 'k', 'args', 'args', json_extract(v,'$.state.input'))
    else json_object('id', id, 'k', 'args', 'unread', json('true')) end
from o where :args = 1 and json_type(v,'$.state.input') <> 'null'
union all
-- A result that fills the panel's 24 KB also has its whole length (calls.sh outmore).
-- SQLite stops at a NUL, in length() as in a text it prints, so a result with one gives no length.
-- It is looked for in the JSON: SQLite 3.40 (Debian 12) drops a text's rest as it takes the text out,
-- and two paths asked for at once come as JSON. An escaped backslash before "u0000" is no NUL.
select json_patch(json_object('id', id, 'k', 'out',
  'ts', case when t1 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', t1 / 1000.0, 'unixepoch') end,
  'err', json(failed),
  'out', substr(txt, 1 + :off, :cap) || case when :mark = 1 and length(txt) > :cap then char(10) || char(10) || '… (cut at 4,194,304 characters of ' || length(txt) || ')' else '' end, 'lines', length(txt) - length(replace(txt, char(10), '')) + 1,
  'ms', case when t0 is null or t1 is null then null else t1 - t0 end),
  case when :cap = 24576 and length(txt) >= :cap and not instr(replace(json_extract(v,'$.state.content','$.state.error'), '\\', ''), '\u0000') then json_object('chars', length(txt)) else '{}' end)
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
