-- agent-threads: one read of an OpenCode session, as extractor events (opencode.sh read).
-- Bound by the caller: :sid the session, :off the settled prompts to skip, :win how many prompts
-- to read, :think 1 to keep the model's reasoning. Prints the "chunk" line, the title, then each
-- prompt's events in order. Selects named fields only: tool input and output and image data never
-- leave the database, and reasoning only with :think. A subagent's session has a parent, whose agent
-- writes its first prompt (who). A later one can be a person's, who opened that session.
with who as (
  select case when s.parent_id is null then '{}'
    else json_object('o','peer','n', case when u.parent_id is null then 'main' end) end w
  from session s left join session u on u.id = s.parent_id where s.id=:sid),
users as (
  select id, time_created t, row_number() over (order by time_created, id) - 1 n
  from message where session_id=:sid and json_extract(data,'$.role')='user'),
win as (select * from users where n >= :off and n < :off + :win),
msgs as (
  select m.id, m.time_created mt, m.data, u.n un, u.t ut, u.id uid,
    json_extract(m.data,'$.role') role
  from message m join win u on u.id = case json_extract(m.data,'$.role')
    when 'user' then m.id else json_extract(m.data,'$.parentID') end
  where m.session_id=:sid),
last as (
  select un, id, uid, data, row_number() over (partition by un order by mt desc, id desc) r
  from msgs where role='assistant'),
-- A shell command the person typed after "!": OpenCode writes a prompt with this text of its own, and
-- the command is the call that answers it, in a reply that never gets a finish.
shells as (
  select u.n un, json_extract(c.data,'$.state.input.command') cmd, json_extract(c.data,'$.state.status') st
  from win u cross join part t on t.message_id = u.id cross join msgs a on a.un = u.n and a.role = 'assistant'
    cross join part c on c.message_id = a.id
  where json_extract(t.data,'$.text') = 'The following tool was executed by the user' and json_extract(t.data,'$.synthetic') = 1
    and json_extract(c.data,'$.type') = 'tool'),
-- The last replies with a call that ended the turn, which only the call's error says: the person
-- refused it or closed the question it asked (OpenCode's own words; a refusal with a message has
-- other ones, and OpenCode goes on), or stopped a command that runs as a subagent.
cut as (
  select l.un, max(json_extract(p.data,'$.state.error') = 'Cancelled') stopped
  from last l cross join part p on p.message_id = l.id
  where l.r = 1 and json_extract(p.data,'$.type') = 'tool' and json_extract(p.data,'$.state.status') = 'error'
    and (json_extract(p.data,'$.state.error') like 'The user rejected permission to use this specific tool call.%'
      or json_extract(p.data,'$.state.error') = 'The user dismissed this question'
      or (json_extract(p.data,'$.state.error') = 'Cancelled'
        and exists (select 1 from part x where x.message_id = l.uid and json_extract(x.data,'$.type') = 'subtask')))
  group by l.un),
-- A turn is finished when its last reply stopped, was aborted or failed.
fin as (
  select un, case when un in (select un from cut where stopped) then 'MessageAbortedError' else json_extract(data,'$.error.name') end err,
    json_extract(data,'$.time.completed') done,
    case when un in (select un from shells where st <> 'running') then 'stop' else json_extract(data,'$.finish') end finish
  from last where r = 1),
done as (
  select un, done from fin
  where err is not null or (done is not null and finish is not null and finish <> 'tool-calls')),
settled as (select coalesce(max(un), :off - 1) un from done),
parts as (
  select p.id, p.message_id, json_extract(p.data,'$.type') ty, p.data
  from part p join msgs m on m.id = p.message_id
  where p.session_id=:sid
    and (json_extract(p.data,'$.type') in ('text','tool','file','compaction','subtask')
      or (:think = 1 and json_extract(p.data,'$.type') = 'reasoning'))),
-- The prompts that shorten the session: 1 the person's (/compact), 2 OpenCode's own (auto), when the
-- model's context is full in the middle of a turn.
comps as (
  select p.message_id, 1 + coalesce(json_extract(p.data,'$.auto'),0) by_whom
  from win u cross join part p on p.message_id = u.id where json_extract(p.data,'$.type') = 'compaction'),
-- The prompts a turn ends with: an abort (stopped), or the last reply's stop. OpenCode goes on after
-- its own summary, and a /compact comes after the turn's end. A refused call ends the turn too, but
-- settles nothing (done): with OpenCode's setting continue_loop_on_deny it goes on.
ended as (
  select f.un, u.t, u.id, coalesce(f.done, u.t) at, coalesce(f.err = 'MessageAbortedError', 0) stopped
  from fin f join win u on u.n = f.un left join comps c on c.message_id = u.id
  where (f.err is not null and coalesce(c.by_whom, 0) <> 1)
    or (c.by_whom is null and f.done is not null and (f.finish <> 'tool-calls' or f.un in (select un from cut)))),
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
  -- The prompt: its typed text and the image types. Image data stays in the database. A command that
  -- runs as a subagent (/review) has its name alone, and a shell command its line.
  select m.un, m.ut, m.uid, 0 ord, m.mt, m.id mid, '' pid,
    json_patch(json_object('k','p','o','human','ts', strftime('%Y-%m-%dT%H:%M:%fZ', m.mt / 1000.0, 'unixepoch'),
      't', substr(coalesce((select group_concat(json_extract(x.data,'$.text'), char(10)) from parts x
        where x.message_id = m.id and x.ty = 'text'
        and coalesce(json_extract(x.data,'$.synthetic'),0) = 0
        and coalesce(json_extract(x.data,'$.ignored'),0) = 0),
        (select '/' || json_extract(x.data,'$.command') from parts x where x.message_id = m.id and x.ty = 'subtask'),
        (select '!' || cmd from shells where un = m.un), ''), 1, 200000)),
      coalesce(case when m.un = 0 then (select w from who) end, '{}'))
    || '' line,
    (select json_group_array(json_extract(x.data,'$.mime')) from parts x
      where x.message_id = m.id and x.ty = 'file' and json_extract(x.data,'$.mime') like 'image/%') imgs,
    coalesce((select max(by_whom) from comps x where x.message_id = m.id), 0) comp
  from msgs m where m.role = 'user'
  union all
  -- A reply's text and tool calls, in order. A text is marked (a) as the answer when its message
  -- finished with no call to make and no error; one cut at the length limit is not. A call's
  -- status is there so that the read differs once a call ends (core/read.js, sameread.js).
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
  -- A reply's tokens. input leaves out the cached tokens, output leaves out reasoning. A summary's
  -- say nothing of who answered the turn, and those of a /compact nothing of when it ended (ct, not ts).
  select m.un, m.ut, m.uid, 2, m.mt, m.id, '~',
    json_object('k','m','id', m.id, 'a', json_extract(m.own,'$.agent'), 'm', json_extract(m.own,'$.modelID'), 'e', json_extract(m.own,'$.variant'),
      case when m.uid in (select message_id from comps where by_whom = 1) then 'ct' else 'ts' end,
        strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(json_extract(m.data,'$.time.completed'), m.mt) / 1000.0, 'unixepoch'),
      'u', json_object('i', coalesce(json_extract(m.data,'$.tokens.input'),0),
        'o', coalesce(json_extract(m.data,'$.tokens.output'),0) + coalesce(json_extract(m.data,'$.tokens.reasoning'),0),
        'cr', coalesce(json_extract(m.data,'$.tokens.cache.read'),0),
        'cc', coalesce(json_extract(m.data,'$.tokens.cache.write'),0))), null, 0
  from (select *, case when coalesce(json_extract(data,'$.summary'),0) = 0 then data end own from msgs) m
  where m.role = 'assistant' and coalesce(json_extract(m.data,'$.tokens.total'),
    json_extract(m.data,'$.tokens.input'), 0) > 0
  union all
  -- An error other than an abort.
  select m.un, m.ut, m.uid, 3, m.mt, m.id, '~~',
    json_object('k','e','t', substr(coalesce(json_extract(m.data,'$.error.data.message'), json_extract(m.data,'$.error.name')), 1, 2000)), null, 0
  from msgs m where m.role = 'assistant' and json_extract(m.data,'$.error.name') is not null
    and json_extract(m.data,'$.error.name') <> 'MessageAbortedError'
  union all
  -- The end of a turn: an abort, or the last reply's stop.
  select e.un, e.t, e.id, 4, 9e15, '', '',
    case when e.stopped then json_object('k','i','ts', strftime('%Y-%m-%dT%H:%M:%fZ', e.at / 1000.0, 'unixepoch'))
      else json_object('k','d','ms', e.at - e.t, 'ts', strftime('%Y-%m-%dT%H:%M:%fZ', e.at / 1000.0, 'unixepoch')) end, null, 0
  from ended e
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
-- A prompt with nothing typed is no row: "on" says that what follows is the turn's above, which goes
-- on (go), or has ended (end: a /compact with its summary begun). ts: when, where the turn ends with
-- this prompt's answer, whose "d" has the time from here on alone.
select case
  when ord = 0 and (comp > 0 or (imgs = '[]' and json_extract(line,'$.t') = '')) then json_object('k','on',
    'st', case when comp <> 1 then 'go' when un in (select un from fin) then 'end' end,
    'ts', case when un in (select un from ended where not stopped) then json_extract(line,'$.ts') end)
    || case when comp > 0 then char(10) || json_object('k','c','ts', json_extract(line,'$.ts')) else '' end
  when ord = 0 and imgs <> '[]' then json_patch(line, json_object('img', json(imgs), 'u', mid))
  else line end
from ev
where not (ord = 0 and comp = 0 and imgs = '[]' and json_extract(line,'$.t') = '' and un not in (select un from fin))
order by un, ord <= 0 desc, ord >= 4, mt, mid, ord, pid;
