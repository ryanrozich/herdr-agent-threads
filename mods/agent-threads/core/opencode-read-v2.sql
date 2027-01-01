-- agent-threads: one read of an OpenCode 2.x session, from session_message and
-- session_part (opencode.sh read).
-- Same bindings and output as opencode-read.sql: :sid the session, :off the settled prompts to
-- skip, :win how many prompts to read, :think 1 to keep the model's reasoning. 2.x keeps a message in one row, and
-- from 2.4 what a reply holds in rows of session_part (held, below). The rows are typed user,
-- assistant, idle, system, compaction, shell, skill or synthetic, in seq order. A reply has no parent
-- id: it belongs to the prompt before it. A queued prompt gets its row only once the turn before it
-- ends, and an "idle" row follows the last turn of a run (from 2.1). Selects named fields only: tool
-- input and output and image data never leave the database, and reasoning only with :think.
with msg as (
  select id, seq, type, time_created t, data from session_message where session_id=:sid),
-- Who a prompt is from. A subagent's session has a parent, whose agent writes its first
-- prompt. A later one can be a person's, who opened that session: 2.x begins the agent's with a
-- sentence of its own.
who as (
  select case when s.parent_id is null then '{}'
    else json_object('o','peer','n', case when u.parent_id is null then 'main' end) end w
  from session_v2 s left join session_v2 u on u.id = s.parent_id where s.id=:sid),
-- What a reply can follow, which takes a prompt's place as in 1.x, so that nothing comes behind a turn
-- that is settled: a prompt, a skill the person calls, a compaction, a shell command they typed after
-- "!", or a line of OpenCode's own (synthetic: what a background command or a subagent gave back, a
-- note for the model, or from 2.7 the prompt of an automation).
users as (
  select id, seq, t, type, data, row_number() over (order by seq) - 1 n,
    lead(seq) over (order by seq) nseq, lead(t) over (order by seq) nt
  from msg where type in ('user','skill','compaction','shell','synthetic')),
-- before: a turn still ran there. The nearest row above that says so decides: not a shell command, a
-- line of OpenCode's own or a /compact, which change nothing of it. But a turn goes on from a line that
-- tells the model to: OpenCode writes one when a reply was cut off at the output limit, came back empty,
-- or was broken off by a reload. The first two have nothing but their text.
-- answer: where the agent goes on after a line of OpenCode's own, with a reply or by shortening the
-- session first. The idle row of the turn above can come between them, and so can a shell command or a
-- /compact. Of several lines the last one is answered.
near as (
  select u.*, u.type = 'synthetic' and coalesce(json_extract(u.data,'$.metadata.source'), '') = 'automation' auto,
    u.type = 'synthetic' and coalesce(json_extract(u.data,'$.metadata.notice') = 'reload'
      or json_extract(u.data,'$.text') like 'Your last response hit the output token limit%'
      or json_extract(u.data,'$.text') like 'Your previous response had no visible output.%', 0) or coalesce((
    select case p.type when 'idle' then 0 when 'assistant' then json_extract(p.data,'$.error.type') is null
      and coalesce(json_extract(p.data,'$.finish'), 'tool-calls') = 'tool-calls' else 1 end
    from session_message p
    where p.session_id=:sid and p.seq < u.seq and (p.type in ('user','skill','assistant','idle')
      or (p.type = 'compaction' and coalesce(json_extract(p.data,'$.reason'), '') <> 'manual')
      or (p.type = 'synthetic' and (json_extract(p.data,'$.metadata.source') = 'automation'
        or json_extract(p.data,'$.metadata.notice') = 'reload'
        or json_extract(p.data,'$.text') like 'Your last response hit the output token limit%'
        or json_extract(p.data,'$.text') like 'Your previous response had no visible output.%')))
    order by p.seq desc limit 1), 0) before,
    case u.type when 'synthetic' then (
      select case when p.type in ('assistant','compaction') then p.seq end
      from session_message p
      where p.session_id=:sid and p.seq > u.seq and (p.type in ('user','skill','assistant','synthetic')
        or (p.type = 'compaction' and coalesce(json_extract(p.data,'$.reason'), '') <> 'manual'))
      order by p.seq limit 1) end answer
  from users u where n >= :off and n < :off + :win),
-- mid: what comes between such a line and its answer, where a turn runs too (runs). In one select: with
-- another around it SQLite worked all of this out again for each use.
win as (
  select *, coalesce(max(answer) over above, 0) > seq mid, before or coalesce(max(answer) over above, 0) > seq runs
  from near window above as (order by seq rows between unbounded preceding and 1 preceding)),
-- Each prompt's messages by an index on the session and seq, prompts first (cross join keeps that
-- order): with the prompts looked up for every message, a read went through the whole session
-- several times.
msgs as (
  select m.id, m.seq, m.time_created mt, m.type, m.data, u.n un, u.t ut, u.id uid
  from win u cross join session_message m
    on m.session_id=:sid and m.seq > u.seq and m.seq < coalesce(u.nseq, 9e18)
  where m.type in ('assistant','idle')),
last as (
  select un, id, seq, data, row_number() over (partition by un order by seq desc) r
  from msgs where type='assistant'),
-- A shell command of 1.x, in a session 2.x took over: a line of OpenCode's own with this text, and the
-- command is the call that answers it, in a reply that never gets a finish.
old as (
  select w.n un, coalesce(
    (select json_extract(c.value,'$.state.input.command') from json_each(l.data,'$.content') c where json_extract(c.value,'$.type') = 'tool'),
    (select json_extract(p.data,'$.state.input.command') from session_part p where p.message_id = l.id and p.type = 'tool')) cmd
  from win w join last l on l.un = w.n and l.r = 1
  where w.type = 'synthetic' and json_extract(w.data,'$.text') = 'The following tool was executed by the user'),
-- how: what the prompt is to the reader. A row of its own (row); no row, and the turn above goes on (go)
-- or is over (end: a /compact between turns); or nothing (none: a line that nothing answered). auto: an
-- automation's prompt, which stands for one a person typed.
fin as (
  select w.n un, w.seq, w.t ut, w.nt, w.id uid, w.data wd, l.data ld, w.auto,
    case when w.type = 'skill' or (w.type = 'user' and (coalesce(json_extract(w.data,'$.text'), '') <> ''
        or exists (select 1 from json_each(w.data,'$.files') f where json_extract(f.value,'$.mime') like 'image/%'))) or w.auto then 'row'
      when w.runs or w.type = 'user' then 'go'
      when w.type = 'shell' then 'row'
      when w.type = 'synthetic' then case when w.answer is null then 'none' else 'row' end
      when json_extract(w.data,'$.reason') = 'manual' then 'end' else 'go' end how,
    (select cmd from old where old.un = w.n) oldcmd,
    json_extract(l.data,'$.error.type') err, json_extract(l.data,'$.time.completed') done,
    json_extract(l.data,'$.finish') finish,
    -- Not the idle row of the turn above, which can come behind a skill or a line that is answered after
    -- it, or behind what comes between (mid): it says "succeeded", and nothing has replied yet.
    (select json_extract(i.data,'$.outcome') from msgs i where i.un = w.n and i.type = 'idle' and i.seq > coalesce(l.seq, w.seq)
      and ((w.type not in ('synthetic','skill') and not w.mid) or l.un is not null or json_extract(i.data,'$.outcome') <> 'succeeded') order by i.seq desc limit 1) idle,
    (select i.mt from msgs i where i.un = w.n and i.type = 'idle' order by i.seq desc limit 1) idleAt,
    w.type wtype, json_extract(w.data,'$.status') wstatus
  from win w left join last l on l.un = w.n and l.r = 1),
-- A turn is finished when its last reply stopped or failed, or an idle row follows it. OpenCode goes on
-- after a compaction. It was stopped when the reply was aborted or the idle row says so. A shell
-- command between turns is finished with the command, or by what comes after it (nt): it can run on for
-- hours, and a read cannot come back to it, so its time shows only when it ended before that.
done as (
  select un, ut, uid, how, coalesce(done, idleAt, ut) at, coalesce(err = 'aborted' or idle = 'interrupted', 0) stopped
  from fin
  where not (wtype = 'shell' and how = 'row')
    and (err is not null or idle is not null or (finish is not null and finish <> 'tool-calls') or (oldcmd is not null and done is not null))
  union all
  select un, ut, uid, how, case when nt is null or json_extract(wd,'$.time.completed') <= nt then json_extract(wd,'$.time.completed') end, 0
  from fin
  where wtype = 'shell' and how = 'row' and (wstatus <> 'running' or nt is not null)),
-- A last reply that was cut off, failed or came back empty, with no idle row yet: OpenCode can still tell
-- the model to go on.
cut as (
  select l.un from last l
  where l.r = 1 and l.un = (select max(un) from last)
    and not exists (select 1 from msgs i where i.type = 'idle' and i.un >= l.un and i.seq > l.seq)
    and (json_extract(l.data,'$.finish') = 'length' or json_extract(l.data,'$.error.type') is not null or not (
      exists (select 1 from session_part p where p.message_id = l.id and (p.type = 'tool' or (p.type = 'text' and trim(json_extract(p.data,'$.text')) <> '')))
      or exists (select 1 from json_each(l.data,'$.content') c where json_extract(c.value,'$.type') = 'tool'
        or (json_extract(c.value,'$.type') = 'text' and trim(json_extract(c.value,'$.text')) <> ''))))),
-- Not past a /compact that still runs, whose tokens come with its end, nor past a line that nothing
-- answered yet, nor past such a last reply: a shell command typed beside one of them ends sooner. What
-- starts a turn after them says that they are over.
settled as (
  select coalesce(max(un), :off - 1) un from done
  where un < coalesce((select min(h.un) from (select un from fin where how = 'none' or (how = 'end' and wstatus = 'running') union all select un from cut) h
    where h.un >= coalesce((select max(un) from fin where wtype <> 'compaction' and wtype <> 'shell' and how = 'row'), -1)), 9e18)),
-- What a reply holds, in order. From 2.4 each part is a row of session_part, and the message's own
-- content is empty. An older message has them all in its content, and one written by both has the
-- parts first, as OpenCode itself reads them.
held as (
  select m.un, m.seq, m.id, m.data, p.ordinal ord, p.data v
  from msgs m cross join session_part p on p.message_id = m.id where m.type = 'assistant'
  union all
  select m.un, m.seq, m.id, m.data, 100000 + c.key, c.value
  from msgs m, json_each(m.data,'$.content') c where m.type = 'assistant'
  union all
  -- A shell command is a call, by its row's id (opencode-calls-v2.sql). Its times and outcome show only
  -- when it ended before its turn did (over: the row after it, or the end of the turn it was typed in).
  -- One that ran on is over for the reader, which cannot come back to it, with no time and no outcome.
  -- So is one that ended with no end time.
  select n, seq, id, data, 0, json_patch(json_object('type', 'tool', 'name', 'shell', 'id', id), case
    when status <> 'running' and ended is not null and ended <= coalesce(over, ended)
      then json_object('time', json_extract(data,'$.time'), 'state', json_object('status', 'completed', 'metadata', json_object('exit', json_extract(data,'$.exit'))))
    else json_object('state', json_object('status', case when over is null and status = 'running' then status else 'completed' end)) end)
  from (select w.n, w.seq, w.id, w.data, json_extract(w.data,'$.status') status, json_extract(w.data,'$.time.completed') ended,
    case when w.nt is null and not exists (select 1 from done d where d.un = w.n and d.how = 'go') then null
      else min(coalesce(w.nt, 9e18), coalesce((select d.at from done d where d.un = w.n and d.how = 'go'), 9e18)) end over
    from win w where w.type = 'shell')),
items as (
  select un, seq, id, ord, json_extract(v,'$.type') ty, v,
    json_extract(data,'$.finish') not in ('tool-calls','unknown','length') and json_extract(data,'$.error') is null ans
  from held
  where json_extract(v,'$.type') in ('text','tool') or (:think = 1 and json_extract(v,'$.type') = 'reasoning')),
thoughts as (
  select un, seq, id, ord, json_extract(v,'$.time.completed') ended,
    trim(replace(coalesce(json_extract(v,'$.text'), ''), '[REDACTED]', ''), char(9,10,13,32)) t
  from items where ty = 'reasoning'),
-- Each call's times and outcome, as opencode-calls-v2.sql reads them: it starts when it ran, else
-- when it was made. A time counts when it is a number above 0, an end only when not before the start.
calls as (
  select un, seq, id, ord, v, json_extract(v,'$.state.status') status,
    coalesce(case when json_type(v,'$.time.ran') in ('integer','real') and json_extract(v,'$.time.ran') > 0 then json_extract(v,'$.time.ran') end,
      case when json_type(v,'$.time.created') in ('integer','real') and json_extract(v,'$.time.created') > 0 then json_extract(v,'$.time.created') end) t0,
    case when json_type(v,'$.time.completed') in ('integer','real') and json_extract(v,'$.time.completed') > 0 then json_extract(v,'$.time.completed') end t1
  from items where ty = 'tool'),
ev as (
  -- The prompt: its typed text and the image types. Image data stays in the database. A skill has its
  -- name, since its text is not the person's, and a shell command its line. A line of OpenCode's own
  -- that the agent answers once its turn has ended wakes it, as Claude Code's task notification does.
  -- For a prompt with no row "on" says what becomes of the turn above. ts: when, where the turn ends with
  -- this prompt's answer, whose "d" has the time from here on alone.
  select w.un, w.seq, 0 ord, '' pid, w.uid mid,
    case w.how when 'row' then json_patch(json_object('k','p','o', case when w.auto then 'scheduled' when w.wtype = 'synthetic' and w.oldcmd is null then 'task-notification' else 'human' end,
        'ts', w.iso, 't', substr(case w.wtype when 'user' then coalesce(json_extract(w.wd,'$.text'), '') when 'skill' then '/' || json_extract(w.wd,'$.name')
          when 'shell' then '!' || json_extract(w.wd,'$.command') else case when w.auto then json_extract(w.wd,'$.text') else '!' || w.oldcmd end end, 1, 200000)),
        coalesce(case when w.wtype = 'user' and (not exists (select 1 from session_message p where p.session_id=:sid and p.type = 'user' and p.seq < w.seq)
          or json_extract(w.wd,'$.text') like 'You are a subagent spawned by another session.%') then (select w from who) end, '{}'))
      else json_object('k','on','st', w.how, 'ts', case when w.un in (select un from done where not stopped) then w.iso end) end
    || case when w.wtype = 'compaction' and w.wstatus <> 'failed' then char(10) || json_object('k','c','ts', w.iso) else '' end line,
    (select json_group_array(json_extract(f.value,'$.mime')) from json_each(w.wd,'$.files') f
      where json_extract(f.value,'$.mime') like 'image/%') imgs,
    w.wtype wtype
  from (select *, strftime('%Y-%m-%dT%H:%M:%fZ', ut / 1000.0, 'unixepoch') iso from fin) w where w.how <> 'none'
  union all
  -- A reply's text and tool calls, in order. A text is marked (a) as the answer when its message
  -- finished with no call to make and no error; one cut at the length limit is not. A call's
  -- status is there so that the read differs once a call ends (core/read.js, sameread.js).
  select x.un, x.seq, 1, printf('%06d', x.ord), x.id,
    case when x.ty = 'text' and x.ans then json_object('k','t','a',1,'t', substr(json_extract(x.v,'$.text'), 1, 200000))
      when x.ty = 'text' then json_object('k','t','t', substr(json_extract(x.v,'$.text'), 1, 200000))
      end, null, ''
  from items x
  where x.ty = 'text' and length(json_extract(x.v,'$.text')) > 0
  union all
  select c.un, c.seq, 1, printf('%06d', c.ord), c.id,
    json_object('k','u','n', json_extract(c.v,'$.name'), 'id', json_extract(c.v,'$.id'), 'st', c.status,
      'ts', case when c.t0 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', c.t0 / 1000.0, 'unixepoch') end), null, ''
  from calls c
  union all
  -- A finished call's end, and whether it failed (null when the session does not say), after its call.
  -- done: it ended, also where its end time is missing or before its start.
  select c.un, c.seq, 1, printf('%06d', c.ord) || 'x', c.id,
    json_object('k','x','done',1,'id', json_extract(c.v,'$.id'),
      'ts', case when c.t1 >= coalesce(c.t0, 0) then strftime('%Y-%m-%dT%H:%M:%fZ', c.t1 / 1000.0, 'unixepoch') end,
      'f', json(case when c.status = 'error' then 'true'
      when coalesce(json_extract(c.v,'$.name'), '') = '' and json_type(c.v,'$.state.metadata.exit') in ('integer','real') then 'null'
      when coalesce(json_extract(c.v,'$.name'), '') not in ('bash','shell') then 'false'
      when json_type(c.v,'$.state.metadata.exit') in ('integer','real') then case when json_extract(c.v,'$.state.metadata.exit') <> 0 then 'true' else 'false' end
      else 'null' end)), null, ''
  from calls c where c.status in ('completed','error')
  union all
  -- The model's reasoning, only when asked for (:think, for the Inspector's Thinking tab): its
  -- text without the mark a provider leaves for what it hid, or w for a finished block with none.
  select x.un, x.seq, 1, printf('%06d', x.ord), x.id,
    case when x.t <> '' then json_object('k','h','t', substr(x.t, 1, 200000)) else json_object('k','h','w',1) end, null, ''
  from thoughts x where x.t <> '' or x.ended is not null
  union all
  -- A reply's tokens. input leaves out the cached tokens, output leaves out reasoning.
  select m.un, m.seq, 2, '~', m.id,
    json_object('k','m','id', m.id, 'a', json_extract(m.data,'$.agent'), 'm', json_extract(m.data,'$.model.id'),
      'e', nullif(json_extract(m.data,'$.model.variant'), 'default'),
      'ts', strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(json_extract(m.data,'$.time.completed'), m.mt) / 1000.0, 'unixepoch'),
      'u', json_object('i', coalesce(json_extract(m.data,'$.tokens.input'),0),
        'o', coalesce(json_extract(m.data,'$.tokens.output'),0) + coalesce(json_extract(m.data,'$.tokens.reasoning'),0),
        'cr', coalesce(json_extract(m.data,'$.tokens.cache.read'),0),
        'cc', coalesce(json_extract(m.data,'$.tokens.cache.write'),0))), null, ''
  from msgs m where m.type = 'assistant'
    and coalesce(json_extract(m.data,'$.tokens.input'),0) + coalesce(json_extract(m.data,'$.tokens.output'),0)
      + coalesce(json_extract(m.data,'$.tokens.cache.read'),0) + coalesce(json_extract(m.data,'$.tokens.cache.write'),0) > 0
  union all
  -- A summary's tokens. They say nothing of who answered the turn, and those of a /compact between
  -- turns nothing of when it ended (ct, not ts).
  select f.un, f.seq, 2, '~', f.uid,
    json_object('k','m','id', f.uid, case f.how when 'end' then 'ct' else 'ts' end, strftime('%Y-%m-%dT%H:%M:%fZ', f.ut / 1000.0, 'unixepoch'),
      'u', json_object('i', coalesce(json_extract(f.wd,'$.tokens.input'),0),
        'o', coalesce(json_extract(f.wd,'$.tokens.output'),0) + coalesce(json_extract(f.wd,'$.tokens.reasoning'),0),
        'cr', coalesce(json_extract(f.wd,'$.tokens.cache.read'),0),
        'cc', coalesce(json_extract(f.wd,'$.tokens.cache.write'),0))), null, ''
  from fin f where f.wtype = 'compaction'
    and coalesce(json_extract(f.wd,'$.tokens.input'),0) + coalesce(json_extract(f.wd,'$.tokens.output'),0)
      + coalesce(json_extract(f.wd,'$.tokens.cache.read'),0) + coalesce(json_extract(f.wd,'$.tokens.cache.write'),0) > 0
  union all
  -- An error other than an abort: a reply's, or a summary's in the middle of a turn.
  select m.un, m.seq, 3, '~~', m.id,
    json_object('k','e','t', substr(coalesce(json_extract(m.data,'$.error.message'), json_extract(m.data,'$.error.type')), 1, 2000)), null, ''
  from msgs m where m.type = 'assistant' and json_extract(m.data,'$.error.type') is not null
    and json_extract(m.data,'$.error.type') <> 'aborted'
  union all
  select f.un, f.seq, 3, '~~', f.uid,
    json_object('k','e','t', substr(coalesce(json_extract(f.wd,'$.error.message'), json_extract(f.wd,'$.error.type')), 1, 2000)), null, ''
  from fin f where f.wtype = 'compaction' and f.how = 'go' and json_extract(f.wd,'$.error.type') not in ('aborted','compaction.interrupted')
  union all
  -- The end of a turn: an abort, or the last reply's stop.
  select d.un, 9e15, 4, '', '',
    case when d.stopped then json_object('k','i','ts', strftime('%Y-%m-%dT%H:%M:%fZ', d.at / 1000.0, 'unixepoch'))
      else json_object('k','d','ms', d.at - d.ut, 'ts', strftime('%Y-%m-%dT%H:%M:%fZ', d.at / 1000.0, 'unixepoch')) end, null, ''
  from done d where d.how in ('row','go')
  union all
  -- The line after the last finished turn.
  select s.un, 9e15, 5, '', '', json_object('k','settle','id',w.id), null, ''
  from settled s join win w on w.n = s.un
  union all
  -- How many prompts this read settles, and the session's title once OpenCode names it.
  select -1, 0, -1, '', '', json_object('k','chunk','used', (select un from settled) + 1 - :off, 'rewind', json('true'),
    -- A command's end changes no line of its turn once a prompt came after it. Counted, it makes this
    -- output another one, so that the pane is told of it (sameread.js, core/read.js).
    'live', (select count(*) from (select data from session_message where session_id=:sid and type='shell' order by seq desc limit 40)
      where json_extract(data,'$.status') = 'running')), null, ''
  union all
  select -1, 0, -1, '', '', json_object('k','title','t', title), null, ''
  from session_v2 where id=:sid and title is not null and title <> '' and title not like 'New session%')
select case
  when ord = 0 and imgs <> '[]' and wtype = 'user' then json_patch(line, json_object('img', json(imgs), 'u', mid))
  else line end
from ev
order by un, ord <= 0 desc, ord >= 4, seq, ord, pid;
