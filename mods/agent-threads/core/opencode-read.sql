-- agent-threads: one read of an OpenCode session, as extractor events (opencode.sh read).
-- Bound by the caller: :sid the session, :off the settled prompts to skip, :win how many prompts
-- to read, :think 1 to keep the model's reasoning. Prints the "chunk" line, the title, then each
-- prompt's events in order. Selects named fields only: tool input and output and image data never
-- leave the database, and reasoning only with :think.
with users as (
  select id, time_created t, row_number() over (order by time_created, id) - 1 n
  from message where session_id=:sid and json_extract(data,'$.role')='user'),
win as (select * from users where n >= :off and n < :off + :win),
msgs as (
  select m.id, m.time_created mt, m.data, u.n un, u.t ut, u.id uid,
    json_extract(m.data,'$.role') role
  from message m join win u on u.id = case json_extract(m.data,'$.role')
    when 'user' then m.id else json_extract(m.data,'$.parentID') end
  where m.session_id=:sid),
-- A turn is finished when its last reply stopped, was aborted or failed.
last as (
  select un, data, row_number() over (partition by un order by mt desc, id desc) r
  from msgs where role='assistant'),
fin as (
  select un, json_extract(data,'$.error.name') err, json_extract(data,'$.time.completed') done,
    json_extract(data,'$.finish') finish
  from last where r = 1),
done as (
  select un, done from fin
  where err is not null or (done is not null and finish is not null and finish <> 'tool-calls')),
settled as (select coalesce(max(un), :off - 1) un from done),
parts as (
  select p.id, p.message_id, json_extract(p.data,'$.type') ty, p.data
  from part p join msgs m on m.id = p.message_id
  where p.session_id=:sid
    and (json_extract(p.data,'$.type') in ('text','tool','file','compaction')
      or (:think = 1 and json_extract(p.data,'$.type') = 'reasoning'))),
thoughts as (
  select id, message_id, json_extract(data,'$.time.end') ended,
    trim(replace(coalesce(json_extract(data,'$.text'), ''), '[REDACTED]', ''), char(9,10,13,32)) t
  from parts where ty = 'reasoning'),
-- Each call's times and outcome, as opencode-calls.sql reads them: a time counts when it is a
-- number above 0, and an end only when it is not before the start.
calls as (
  select id, message_id, data, json_extract(data,'$.state.status') status,
    case when json_type(data,'$.state.time.start') in ('integer','real') and json_extract(data,'$.state.time.start') > 0 then json_extract(data,'$.state.time.start') end t0,
    case when json_type(data,'$.state.time.end') in ('integer','real') and json_extract(data,'$.state.time.end') > 0 then json_extract(data,'$.state.time.end') end t1
  from parts where ty = 'tool'),
ev as (
  -- The prompt: its typed text and the image types. Image data stays in the database.
  select m.un, m.ut, m.uid, 0 ord, m.mt, m.id mid, '' pid,
    json_object('k','p','o','human','ts', strftime('%Y-%m-%dT%H:%M:%fZ', m.mt / 1000.0, 'unixepoch'),
      't', substr(coalesce((select group_concat(json_extract(x.data,'$.text'), char(10)) from parts x
        where x.message_id = m.id and x.ty = 'text'
        and coalesce(json_extract(x.data,'$.synthetic'),0) = 0
        and coalesce(json_extract(x.data,'$.ignored'),0) = 0), ''), 1, 200000))
    || '' line,
    (select json_group_array(json_extract(x.data,'$.mime')) from parts x
      where x.message_id = m.id and x.ty = 'file' and json_extract(x.data,'$.mime') like 'image/%') imgs,
    (select count(*) from parts x where x.message_id = m.id and x.ty = 'compaction') comp
  from msgs m where m.role = 'user'
  union all
  -- A reply's text and tool calls, in order. A text is marked (a) as the answer when its message
  -- finished with no call to make and no error; one cut at the length limit is not. A call's
  -- status is there so that the read differs once a call ends (core/read.js).
  select m.un, m.ut, m.uid, 1, m.mt, m.id, x.id,
    case when x.ty = 'text' and json_extract(m.data,'$.finish') not in ('tool-calls','unknown','length')
      and json_extract(m.data,'$.error') is null then json_object('k','t','a',1,'t', substr(json_extract(x.data,'$.text'), 1, 200000))
      when x.ty = 'text' then json_object('k','t','t', substr(json_extract(x.data,'$.text'), 1, 200000))
      else json_object('k','u','n', json_extract(x.data,'$.tool'), 'id', json_extract(x.data,'$.callID'), 'st', json_extract(x.data,'$.state.status'),
        'ts', case when c.t0 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', c.t0 / 1000.0, 'unixepoch') end) end, null, 0
  from msgs m join parts x on x.message_id = m.id left join calls c on c.id = x.id
  where m.role = 'assistant' and x.ty in ('text','tool')
    and coalesce(json_extract(m.data,'$.summary'),0) = 0
    and (x.ty <> 'text' or (coalesce(json_extract(x.data,'$.synthetic'),0) = 0 and length(json_extract(x.data,'$.text')) > 0))
  union all
  -- A finished call's end, and whether it failed (null when the session does not say), after its call.
  -- done: it ended, also where its end time is missing or before its start.
  select m.un, m.ut, m.uid, 1, m.mt, m.id, c.id || 'x',
    json_object('k','x','done',1,'id', json_extract(c.data,'$.callID'),
      'ts', case when c.t1 >= coalesce(c.t0, 0) then strftime('%Y-%m-%dT%H:%M:%fZ', c.t1 / 1000.0, 'unixepoch') end,
      'f', json(case when c.status = 'error' then 'true'
      when coalesce(json_extract(c.data,'$.tool'), '') = '' and json_type(c.data,'$.state.metadata.exit') in ('integer','real') then 'null'
      when coalesce(json_extract(c.data,'$.tool'), '') not in ('bash','shell') then 'false'
      when json_type(c.data,'$.state.metadata.exit') in ('integer','real') then case when json_extract(c.data,'$.state.metadata.exit') <> 0 then 'true' else 'false' end
      else 'null' end)), null, 0
  from msgs m join calls c on c.message_id = m.id
  where m.role = 'assistant' and c.status in ('completed','error') and coalesce(json_extract(m.data,'$.summary'),0) = 0
  union all
  -- The model's reasoning, only when asked for (:think, for the Inspector's Thinking tab): its
  -- text without the mark a provider leaves for what it hid, or w for a finished block with none.
  select m.un, m.ut, m.uid, 1, m.mt, m.id, x.id,
    case when x.t <> '' then json_object('k','h','t', substr(x.t, 1, 200000)) else json_object('k','h','w',1) end, null, 0
  from msgs m join thoughts x on x.message_id = m.id
  where m.role = 'assistant' and coalesce(json_extract(m.data,'$.summary'),0) = 0 and (x.t <> '' or x.ended is not null)
  union all
  -- A reply's tokens. input leaves out the cached tokens, output leaves out reasoning.
  select m.un, m.ut, m.uid, 2, m.mt, m.id, '~',
    json_object('k','m','id', m.id, 'a', json_extract(m.data,'$.agent'), 'm', json_extract(m.data,'$.modelID'), 'e', json_extract(m.data,'$.variant'),
      'ts', strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(json_extract(m.data,'$.time.completed'), m.mt) / 1000.0, 'unixepoch'),
      'u', json_object('i', coalesce(json_extract(m.data,'$.tokens.input'),0),
        'o', coalesce(json_extract(m.data,'$.tokens.output'),0) + coalesce(json_extract(m.data,'$.tokens.reasoning'),0),
        'cr', coalesce(json_extract(m.data,'$.tokens.cache.read'),0),
        'cc', coalesce(json_extract(m.data,'$.tokens.cache.write'),0))), null, 0
  from msgs m where m.role = 'assistant' and coalesce(json_extract(m.data,'$.tokens.total'),
    json_extract(m.data,'$.tokens.input'), 0) > 0
  union all
  -- An error other than an abort.
  select m.un, m.ut, m.uid, 3, m.mt, m.id, '~~',
    json_object('k','e','t', substr(coalesce(json_extract(m.data,'$.error.data.message'), json_extract(m.data,'$.error.name')), 1, 2000)), null, 0
  from msgs m where m.role = 'assistant' and json_extract(m.data,'$.error.name') is not null
    and json_extract(m.data,'$.error.name') <> 'MessageAbortedError'
  union all
  -- The end of a turn: an abort, or the last reply's stop.
  select f.un, u.t, u.id, 4, 9e15, '', '',
    case when f.err = 'MessageAbortedError' then json_object('k','i','ts', strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(f.done, u.t) / 1000.0, 'unixepoch'))
      else json_object('k','d','ms', coalesce(f.done, u.t) - u.t, 'ts', strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(f.done, u.t) / 1000.0, 'unixepoch')) end, null, 0
  from fin f join win u on u.n = f.un
  where f.err is not null or (f.done is not null and f.finish is not null and f.finish <> 'tool-calls')
  union all
  -- The line after the last finished turn.
  select s.un, u.t, u.id, 5, 9e15, '', '', json_object('k','settle','id',u.id), null, 0
  from settled s join win u on u.n = s.un
  union all
  -- How many prompts this read settles, and the session's title once OpenCode names it.
  select -1, 0, '', -1, 0, '', '', json_object('k','chunk','used', (select un from settled) + 1 - :off, 'rewind', json('true')), null, 0
  union all
  select -1, 0, '', -1, 0, '', '', json_object('k','title','t', title), null, 0
  from session where id=:sid and title not like 'New session%')
select case
  when ord = 0 and comp > 0 then json_object('k','c','ts', json_extract(line,'$.ts'))
  when ord = 0 and imgs <> '[]' then json_patch(line, json_object('img', json(imgs), 'u', mid))
  else line end
from ev
where not (ord = 0 and comp = 0 and imgs = '[]' and json_extract(line,'$.t') = '')
order by un, ord <= 0 desc, ord >= 4, mt, mid, ord, pid;
