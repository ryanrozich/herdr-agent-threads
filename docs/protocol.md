# The session server's protocol

The session server (`mods/agent-threads/server/`) reads agent transcripts on a machine and serves the parsed sessions. This page is the protocol it speaks, versions 1 and 2, as the code has it (`server/protocol.js` for the checks and shapes, `server/index.js` for the ops). `docs/develop.md` says how the server is started and where its socket lives.

Version 1 was made for the mod. Its sessions and turns travel in the mod's own form (see "The wire form"), which follows `core/turns.js` and can change with any mod version. Another client can use the framing, the ops, the cursors and the errors on this page. It should not build on the fields inside a session or a turn yet.

Version 2 is for a client that is not the mod. Today it is version 1 with two stricter rules (see "Versions"), and its sessions and turns still travel in the mod's form. It is a draft until that form is replaced by a written one: until then a version 2 client can rely on the framing, the ops, the cursors, the errors and the strict checks, and on nothing inside a session or a turn.

## The golden file

`test/fixtures/protocol/v1.golden` holds real request lines and the reply line each one got, for every op and for every error a request alone can cause (all but `internal`, and `cancelled` and `timeout`, which need a request still in flight), first as lines and then over the WebSocket. The reply to `hello` is one line on the wire; the file goes on with it over lines that start with two spaces, with each op and each capability on a line of its own. `test/server-golden.test.js` sends the requests again and fails when a reply or a push differs, so a change to what the file covers shows as a diff of that file. The same test checks that this page has a section for every op and a row for every error code.

To change the protocol: change the code, run `bun test/make-golden.js` to write the file again, read the diff, and change this page to match. When the file clashes in a merge, do not put it together by hand: settle `test/make-golden.js`, run it, and read the diff to main. The requests are the `STEPS` and `WS_STEPS` lists in `test/make-golden.js`, read against the short made-up transcript `test/fixtures/protocol/session.jsonl`.

In the file a line starting `# ` is a note, `> ` is a request line, `< ` is its reply line and `! ` is a push that followed it. A line starting `= ` opens a WebSocket connection: the requests before the first one were sent as lines, and those after it as WebSocket messages. Four values differ by machine or run and are written as names: `$FILE` (the transcript's path), `$NODE` and `$PID` (in hello's reply) and `$NOW` (the clock in the reply of `agents`). The server in the file has the run id `golden`, the hash `golden` and the WebSocket token `golden-token`.

## Messages

One JSON message per line, UTF-8, ended by a newline. The server writes one reply line for each request line. Over the WebSocket each message is one text message with no newline, and the server also sends pushes and a question of its own (see "The WebSocket"). Replies come as each finishes, not in the order asked, so match them by `id`.

A request:

```json
{ "id": "q1", "v": 1, "op": "open", "file": "/abs/session.jsonl", "harness": "claude" }
```

| Field | Value |
| --- | --- |
| `id` | A string of at most 256 UTF-8 bytes, or a finite number. The reply carries it back. |
| `v` | The protocol version of this request, `1` or `2`. The reply carries the same. |
| `deadline_ms` | Optional, on any op. How long the request may take, an integer from 1 to 120,000 (see "Deadlines and cancelling"). |
| `op` | One of the ops below. Three of them are for the WebSocket only. |

A reply is one of:

```json
{ "id": "q1", "v": 1, "ok": { } }
{ "id": "q1", "v": 1, "error": { "code": "bad_request", "message": "n must be an integer >= 1", "retry": "no" } }
```

A reply's `id` is `null` when the request line was not JSON, or had no `id`, or one over 256 bytes. A push is not a reply: it has no `id` and no `ok` of a request, and is told apart by its `push` field. Neither is the server's question whether the client is there, which has an `ask` field.

No reply line is over 1,048,576 UTF-8 bytes (1 MiB), its newline included. What does not fit is paged (`turns`, `ledger`, `export`), cut in pieces (`turn`, a part of an `export`) or left for another request (`calls`).

A client ignores a reply field it does not know.

## Versions

The server speaks versions 1 and 2, and each request says which it is in with `v`. One connection can carry both. A `v` the server does not speak answers the error `bad_version`, whose `versions` field lists the ones it has.

A client that does not know the server sends `hello` first, with every version it speaks in `versions`. The server picks the highest one both have, and the reply's `v` is that pick. With none in common the reply is `bad_version`. A server from before this page had no `versions` field: it reads the request's `v` only, so a client that also sends `v: 1` gets that server's version 1 hello, with no `versions` in the reply.

Within a version the protocol only grows: new ops, new optional request fields, new reply fields. `hello` says what a server has (its `capabilities`), so a client uses an op only when it is listed.

What version 2 changes from version 1:

- A request field the op does not have is refused with `bad_request`, and the message names the field. Version 1 ignores it, so a misspelt field there is silently dropped.
- `detail` names its call in `call` only. Version 1 also reads the request's own `id` for it. A `detail` page field (`next`, `from`, `max`) with no `rev: 2` is refused too.

## Deadlines and cancelling

**A deadline.** Any request may carry `deadline_ms`. The server answers by then with what it has:

- `open` and the first page of `turns` wait for the read no longer than the deadline. When the read is not done by then the reply is what the server has so far, with `partial: true` beside `loaded: false`. The reply's cursor is where to go on from.
- `follow` waits no longer than the deadline, and answers `woke: "timeout"`.
- `search` looks at the session a slice at a time and stops at the first slice that ends past the deadline. The reply holds the matches found by then, with `partial: true`, and `next` to go on from. It always looks at one slice, so a client that sends `next` as `after` gets to the end however short its deadline is. A read of new lines that the deadline cut short makes the reply `partial` too. It answers the error `timeout` only when it still has no answer a second after the deadline. This is revision 3 of the op; revisions 1 and 2 always answered `timeout`.
- `turn`, `calls`, `detail` and `export` answer the error `timeout`, and so does a `pins.save` that still waits for the lock then: nothing was changed. A `calls` or `detail` script, or an export, still running is ended, with every process it started.

A request with no `deadline_ms` behaves as before.

**Cancelling.** `cancel` ends a request that the same connection has in flight (see the op). The ended request answers the error `cancelled`. Each `cancel` has a reply too, so a client that bounds how many replies it may be owed counts a `cancel` as one of them.

**Closing a connection** ends every request it had in flight, and its subscriptions. So a client on a transport that sends one request per connection (`rpc.sh`) cancels by going away: once its process ends, the server holds nothing for it. Requests sent on standard input share one connection, which lasts as long as the server.

What is ended is the request, not the session's read. A read that a cancelled `open` started goes on, and the next request for that session finds it further along.

## Naming a session

Every op but `hello`, `cancel`, `unsubscribe` and `ack` names its session with these fields:

| Field | Value |
| --- | --- |
| `file` | The transcript's absolute path. The server holds a session by its file and its harness, and one of OpenCode by `db` and `oid` too: one path named as two agents' is two sessions. |
| `harness` | The agent that wrote it: `claude`, `codex`, `opencode`, `pi`, `cursor` or `antigravity`. |
| `db`, `oid` | For `opencode` only, and needed there: the database's path and the session's id in it. |

The server reads a session the first time it is named and keeps it in memory. The sessions it holds may take about 256 MiB of memory together. Past that it lets go of the one used longest ago first, but never of one used within the last minute, and never of the one used last. When a request that reads the file (`open`, `turns`, `follow`, a first page of `ledger` or `search`, a `turn` by an id the server does not hold) names a session it still holds, it reads on from where the last read ended, so what the file gained since is in the answer. A cursor from before that is answered as replaced (see "Cursors").

### One of a session's agents

`open`, `turns`, `turn`, `calls`, `detail`, `follow`, `search`, `ledger`, `image` and `thinking`, and over the WebSocket `subscribe` (the ops in `reads` of the `agents` entry in `capabilities`, revision 2), can read one of a Claude Code session's subagents or teammates as a session of its own. The request names the session as always and adds:

| Field | Value |
| --- | --- |
| `agent` | The agent's id, as `agents` gives it. `null` or left out: the session itself. |
| `run` | For an agent of a workflow run: the run's name. |

The reply is what the op answers for any session, with cursors and tokens that are that agent's own. The first prompt, and any other one another agent sent, has the sender `peer`, with the name of the agent that started it (`main` for the session itself). In a teammate's session a prompt that a person typed to it has the sender `you`. What Claude Code puts around such a message for the model is left out, and an agent of a workflow run has the request to the run and its own task as one prompt. The header (`session`) names the agent in `agentRead`, which a session's own header does not have. A transcript that is not there, or is a link, answers `read_failed`.

Whether the agent has ended is the `state` that `agents` gives, not its last turn's `done`: an agent of a workflow run mostly ends on a structured answer, with no closing text, and its last turn stays not done.

A server from before revision 2 ignores `agent` in version 1 and answers for the session itself, so a client asks for the capability first.

## Cursors

A cursor says how far a client has read:

```json
{ "head": "00000000-0000-4000-9000-000000000002", "offset": 5812, "seq": "golden.12" }
```

`head` names the transcript's first record (`null` when it has none yet), `offset` is the bytes read, and `seq` is the server's run id, a dot, and the session's version. The version rises each time a read changes the session. A client keeps the cursor a reply gave and sends it back whole. It never builds one.

A cursor is stale when it comes from another server run, from before the transcript was read again from the top, from another file's head, or from past the end of a file that shrank. A stale cursor is not an error: the reply says `replaced: true`, and the client drops what it holds and takes every turn again.

`turns` pages with a `next` token, a string the client sends back as it is. A token from another server run, or from before the session was read again from the top, answers the error `bad_cursor`. The client then starts the pull over with `next: null`.

## The ops

### `hello`

Says what the server is and what it can do. It is the one op a client may send without knowing the server.

| Request field | Value |
| --- | --- |
| `versions` | Optional. Every version the client speaks, a list of 1 to 16 integers. The server picks the highest it also speaks. With `versions`, the request's `v` is not read and may be left out. |
| `hash` | Optional string: the mod version of the client. The server does not use it. |
| `client` | Optional string: the client's name. The server does not use it. |
| `stats` | Optional boolean (revision 2). `true`: the reply has the server's counters, `stats`. A server from before it leaves it out in version 1 and refuses it by name in version 2. |
| `answers` | Optional boolean (revision 3), for the WebSocket. `true`: the client answers when the server asks whether it is still there (see "Whether the client is there"). It counts in a connection's first `hello`. A server from before it ignores it in version 1 and refuses it by name in version 2. |

Reply:

| Field | Value |
| --- | --- |
| `server` | `"agent-threads"` |
| `v` | The version picked: the highest in `versions` that the server speaks, or the request's `v`. |
| `versions` | Every version the server speaks, `[1, 2]`. |
| `hash` | The mod version the server's files came from, or `dev` in a checkout. |
| `gen` | This run's id. It is the first part of every cursor's `seq`. |
| `node`, `pid` | The Node version and the process id. |
| `cap` | The reply limit in bytes, 1,048,576. |
| `methods` | The ops that have a version of their own, with the version: `{ "search": 1, "ledger": 1 }`. |
| `ops` | The names of the ops it has on a line. Kept for version 1 clients: `capabilities` says more. |
| `capabilities` | One entry for each op this connection can send, by name: `rev`, the op's revision, an integer from 1 that rises when the op gains a field, and the bounds of its fields (the table below). A client uses an op only when it is listed, and keeps its own way of doing the work otherwise. |
| `codes` | Every error code the server can answer (see "Errors"). |
| `deadline_max` | The longest `deadline_ms`, 120,000. |
| `stats` | Only with `stats: true`: counts, sizes in bytes and times in milliseconds since the server started, with no session's id, path or text. `up_ms`: how long it has run. `fresh`: sessions read from nothing to their end, how many (`n`), how many of those it had let go of since their last read (`again`), their time together (`ms`) and the longest (`max_ms`), tries that failed on the way and the wait behind other sessions' first reads included, and their files' `bytes` (an OpenCode session has no file of its own and adds none). `fresh.failed`: how many such tries failed. `memory`: `open` requests, and `turns` requests for a first page with no `since`, that found the session read already. One whose file was replaced since counts in `fresh` too. `dropped`: sessions let go of for the memory budget, `n` and about their `bytes` in memory. `held`: the sessions it holds now, the same. |
| `pushes` | The kinds of push this connection can get after `subscribe`: empty on a line, and the six kinds over the WebSocket. |

| Op | Bounds in its `capabilities` entry |
| --- | --- |
| `hello` | `max_versions` |
| `open` | `wait_max`, `wait_default`; `senders_max`, `rule_chars` (revision 2, which has `senders`) |
| `turns` | `wait_max`, `wait_default`, `max_min`, `max_max`; `limit_max`, `limit_default` (revision 2, which has `from: "end"`; revision 3 has `before`, revision 4 has `fill`, revision 5 has `rest.sums` in the reply); `senders_max`, `rule_chars` (revision 6, which has `senders`) |
| `turn` | `max_min`, `max_max` (revision 2; revision 3 has `turn_id`) |
| `detail` | `max_min`, `max_max` (revision 2) |
| `calls` | `max_ids` |
| `follow` | `wait_max`, `page_min`, `page_max` (revision 2, which has `page`) |
| `search` | `sv`, `max_q`, `limit_default`, `limit_max`, `wait_max`, `wait_default`; `senders_max`, `rule_chars` (revision 2, which has `senders`; revision 3 answers at a deadline, with `partial`) |
| `senders.check` | `max_max`, `rule_chars`, `wait_max`, `wait_default` |
| `ledger` | `lv`, `limit_default`, `limit_max`, `max_min`, `max_max`, `wait_max`, `wait_default` |
| `image` | `max_min`, `max_max` |
| `thinking` | `prompt_chars` |
| `steps` | `steps_max` |
| `export` | `atif` (the version of the trajectory form, `ATIF-v1.7`), `max_min`, `max_max` |
| `pins` | `limit` (the most pins a session has in the pane, 7) |
| `pins.save` | `limit`, `max_bytes` |
| `locate` | `folders_max`, `args_max`, `text_max`, `choices_max` |
| `agents` | `harnesses` (revision 3: whose sessions it lists the agents of; before that `claude` alone; revision 4 has `age`); `limit_default` and `limit_max` (how many agents, and how many runs, a reply lists: 200, and 500 at most); `reads` (revision 2: the ops that take `agent`, see "One of a session's agents") |
| `subscribe` | `credits_default`, `credits_max`; `sv`, `max_q` (revision 2, which has `search`) |

A server from before `capabilities` answers the fields above it only. A client that finds no `capabilities` treats every op in `ops` as revision 1, and sends neither `cancel` nor `deadline_ms`.

Over the WebSocket, hello also carries `token` and must be a connection's first message (see "The WebSocket"). The reply is the same, with the WebSocket's three ops in `capabilities` and the kinds in `pushes`.

### `open`

Reads the session and answers its header with no turns.

| Request field | Value |
| --- | --- |
| `wait_ms` | Optional. How long to wait for the read, an integer from 0 to 25,000. 20,000 when not given. |
| `senders` | Optional. The client's sender rules, a list (see "Sender rules"). When it is not given, or `null`, the session's rules stay as they are. |

Reply: `session` (the header, see "The wire form"), `count` (how many turns it has), `loaded` (the read reached the end of the file), `missing` (the file is not there), `offset` and `size` (bytes read and the file's bytes, `size` null before the first read), and `cursor`. An open that sent `senders` also gets `senders`, `{ "rules": 1, "notes": [] }`: how many of the rules run, and a note for each one that does not.

When the read is not done within `wait_ms`, the reply is what the server has so far, with `loaded: false`. Ask again, or `follow`. A request with a `deadline_ms` also gets `partial: true` in that case.

### `turns`

Answers the header and a page of turns.

| Request field | Value |
| --- | --- |
| `since` | A cursor or `null`. With a cursor, only the turns changed since it. With `null`, or a stale cursor, every turn. Send the same `since` with every page of one pull: a later page sent without it holds every turn from its place on. |
| `next` | `null` for the first page, else the `next` of the page before. |
| `max` | Optional. The reply's limit in bytes, an integer from 65,536 to 1,048,576. |
| `wait_ms` | Optional, as in `open`. Used on the first page only. |

Reply: `session`, `count`, `turns` (the page, in order), `next` (a token, or `null` on the last page), `cursor`, `loaded`, `missing` and `replaced` (the `since` cursor was stale, so these are all the turns).

The cursor is the session's state when the first page was made. Keep the first page's cursor for the next `turns` or `follow`.

A turn too large to fit in one reply beside the header comes as `{ "n": 7, "big": true }`. Fetch it with `turn`.

`count` can be lower than the turns a client holds, after the transcript was replaced. The client cuts its list to `count`.

#### From the newest turn

Seven more optional fields page a session from its end. A request without them is answered as above.

| Request field | Value |
| --- | --- |
| `from` | `"end"`: the page is the newest turns. It does not go with `since`. |
| `limit` | With `from: "end"`: how many turns at most, an integer from 1 to 500, 50 when not given. |
| `summary` | `true`: each turn comes as a summary. It works from either end. |
| `after` | With `from: "end"` and no `next`: the `tail.size` of the tail page the client has (see below). |
| `before` | With `from: "end"` and no `next` or `after`: a turn's number, an integer of 2 or more. The page ends at the turn before it (revision 3). |
| `fill` | With `from: "end"`: how many bytes of turns to aim for, 65,536 to 1,048,576 (revision 4). |
| `senders` | With `from: "end"`: the client's sender rules, a list (see "Sender rules"; `[]` for none). `rest` then says how many of the turns it leaves out are hidden by these rules, not the session's (revision 6). They mark nothing and are kept for no later request, so send them with every page. |

The reply has `from: "end"` too. A server from before these fields ignores them and answers from the top, without `from`, so a client can tell which it got.

The turns are the newest `limit`, oldest first, fewer when they would pass the reply's limit in bytes. `next` is a token for the page before them, `null` when the page starts at turn 1. Send it back with `from: "end"`.

A client that holds a session's turns from number `n` on, and no token for the page before them (it let go of older turns it once had, or the token is from before the session was read again), asks with `before: n`. The reply is the page a `next` token would give, of the session as it is now, with its `cursor`: the turns up to `n - 1`, or up to the last turn when the session has fewer. The server waits up to `wait_ms` for the whole session, since a number means nothing before that, and answers no turns with `count: null` when the wait runs out. A server whose `turns` is under revision 3 does not have `before`: on version 1 it ignores the field and answers its newest page, and on version 2 it refuses the request with `bad_request`, as it does any field an op does not have. So a client asks only when hello says revision 3, and checks that the page ends at `n - 1`.

With `fill` the page takes turns from the newest until one more would pass that many bytes. The newest goes whatever its size, so a page always gets somewhere. It is for a client on a slow link, where `max` alone does not serve: a turn over `max` comes as `{ "n", "big": true }`, a few bytes, so a page of large turns would still name all `limit` of them, each to be fetched whole. Under `fill` such a turn counts for its real size. On a tail page (below) `fill` sets `max` aside, since a tail's turn cannot be fetched in pieces. A server under revision 4 ignores `fill` on version 1 and refuses it on version 2, so a client asks only when hello says revision 4.

`rest` is what the page leaves out, the turns before it: `count`, `size` (about the characters of those turns' JSON), and `first` and `last`, the first and last of their times in milliseconds, each `null` when no turn has one. From revision 5 it also has `sums`, what those turns add up to, so a client that holds only the newest turns can say what the whole session does with no other request: `tools` (tool calls), `input`, `output`, `cacheRead` and `cacheWrite` (tokens), `any` (whether any of the turns records tokens), and `context` and `window` (the tokens in the context window at the newest count among them, and the window that count states, each `null` when there is none). Add the client's own turns to them. The sums stay true as the session grows, since only a session's last turn takes more calls or tokens and the newest page always holds that one. OpenCode is the exception: a running turn takes more also with a prompt queued after it. When a reply brings a turn from before the ones a client holds, the sums may no longer be right. A client that holds the turns from number `n` on asks for them again with `from: "end"`, `before: n + 1`, `limit: 1` and `summary: true`: a page of turn `n` alone, whose `rest.sums` are those of the turns before it. They count when that page's `cursor` is of the same server and file as the client's and not from before it. Without that answer it leaves the figures out until a page gives it new `sums`. Turns fetched later with `before` are taken off them, or the sums of that page's own `rest` take their place. An older server gives no `sums`, and a tail page (below) has none.

When the request gave `senders`, `rest` also has `hidden`: how many of those turns are agent messages with no reply of their own by the rules sent, which the pane does not show while agent messages are hidden. It is the number for the session at the reply's `cursor`. The turns are counted for at most half a second, whatever `wait_ms` is, with other requests let in between. The count is kept, so a later page needs none of it again but for the turns that changed. When it is not done in time, `rest` has `counted` instead, how many of the session's turns are counted so far: ask again, and the count goes on from there. When the session changed since the first page of a `next` token, `rest` has neither. A client with the turns from number `n` on that wants the number alone asks for the page of that one turn as a summary, `before: n + 1`, `limit: 1`, `summary: true`. A server under revision 6 ignores `senders` on version 1 and refuses it on version 2, so a client asks only when hello says revision 6.

A summary is `{ n, v, ts, end, prompt, size, tools, flags }`: the turn's number and version, its start and end times, the first 200 characters of its prompt, about the characters of its JSON, how many tool calls it made, and which of `agent`, `cmd`, `done`, `interrupted`, `self` and `errors` it has. It holds no reply text and no steps.

**A session not read yet.** When the server has not read the file to its end within `wait_ms`, a request from the end never answers turns from the middle of the file. It answers one of two things, both with `loaded: false`, `count: null` and `next: null`:

- **A tail page**, for a file over 8 MiB of Claude Code, Codex, Pi or Antigravity. The server reads the file's last 2 MiB once, beside the read from the top, and after that only the bytes the file gains. The reply has `tail: { at, size, turns, partial }`: where in the file the tail starts, how far it is read, how many turns it holds, and `partial`. `rest` is `{ count: null, size: null, bytes, first, last: null }`, `bytes` the file's bytes before the tail.
- **No turns**, with `tail: null` and `rest: null`, for a smaller file, an OpenCode or Cursor session, or a wait that ran out before the tail was read. Ask again.

How many turns come before a tail is not known until the whole file is read, so a tail's turns are numbered back from the newest: `-1`, then `-2`. `turn` refuses such a number. A tail turn too large for one reply comes as `{ "n": -3, "big": true }` and cannot be fetched until the session is loaded.

When the tail holds no prompt (the file ends in one turn longer than 2 MiB), the page is one turn, the newest part of that turn with an empty prompt, and `tail.partial` is `true`.

A client that shows a tail page asks again with `after` set to that page's `tail.size`. The request then waits, up to `wait_ms`, for a tail read past that size or for the loaded session. Without `after`, a tail that is ready answers at once. Once the reply has `loaded: true` its turns have their real numbers, and the client drops the tail's turns for them.

A read from the top that fails answers `read_failed` for a request from the end too.

### `turn`

Answers one turn as text, in pieces that fit a reply.

| Request field | Value |
| --- | --- |
| `n` | The turn's number, from 1. Not needed, and not read, with a `turn_id`. |
| `at` | Optional. The place in the text to start from, 0 when not given. |
| `tv` | Optional. The `tv` the first piece gave, sent with every later piece. |
| `max` | Optional. The most bytes one piece's reply takes, 65,536 to 1,048,576 (revision 2; revision 1 ignores it). |
| `turn_id` | Optional (revision 3). The turn's stable id, a string, which names the turn in place of `n`. |

Reply: `n`, `json` (a piece of the turn's JSON text), `at` (where the piece starts), `of` (the whole text's length) and `tv` (the turn's version this text is of).

`at` and `of` count UTF-16 code units, as a JavaScript string's `length` does, not bytes or code points: a character outside the Basic Multilingual Plane counts 2. No piece ends inside such a pair.

Join the pieces until their lengths add up to `of`, then parse the text as one wire-form turn. Every later piece must come back with the same `tv` as the first. When it does not, the server no longer has that version's text: start the turn over from `at` 0.

An `n` past the last turn answers `bad_request`.

A turn's number can change when the agent rewrites its transcript. Its stable id is made from the turn itself: the prompt's time in whole seconds since 1970 (`-` when it has none), a hash of the prompt (`w:` and what started it, for work that started by itself), and which of the turns with the same two it is, from 1, joined by `|`. It is the id a pin is kept under, and `core/ids.js` makes it. It changes only when the prompt or its time does, or when an earlier turn with the same two comes or goes.

With a `turn_id`, once the session was read to its end, a turn the server holds is answered as of its last read of the file, without reading it again: `n` in the reply is the number the turn had then. The reply to the first piece (`at` 0) also has `cursor` (what the text is as of, see "Cursors"), `loaded` and `missing`, as `turns` gives them. `turns` or `follow` from that cursor brings what changed since. Send the same `turn_id` with every later piece.

When the server holds no turn with the id, it first reads what the file gained, for up to 20 seconds. If there is still none, it answers `n: null`, with an empty `json` and `tv: null`, which is not an error. With `loaded: true` the session has no such turn. With `loaded: false` the read was not done in that time: ask again. A later piece can be answered this way too, without `loaded` and `missing`, when the turn went in between: start over from `at` 0.

The revisions before 3 do not have `turn_id`. They answer turn `n` in version 1 and refuse the field with `bad_request` in version 2, so send it only when `capabilities` lists `turn` with `rev` 3 or more.

### `calls`

Answers the inputs and results of tool calls, as `core/calls.sh` prints them.

| Request field | Value |
| --- | --- |
| `ids` | A list of 1 to 20 call ids. |
| `tail` | Optional boolean. Read only the end of the transcript, for a call still running. |

Reply: `code` (the script's exit code), `stdout` (one JSON line per part found: `{"id","k":"in","ts","in"}` for a call and `{"id","k":"out","ts","err","out","lines"}` for its result, with `"chars"`, its whole length in characters, when that is 24,576 or more), `stderr` (at most 2,000 characters) and `rest`.

When the output does not fit in one reply, `stdout` keeps whole lines only, and `rest` lists the ids left out. Ask for those again.

### `detail`

Answers one call in full: `calls` for a single id, with the call's whole input as one more line, `{"id","k":"whole","in","len"}`.

| Request field | Value |
| --- | --- |
| `call` | The call's id. |
| `tail` | Optional boolean, as in `calls`. |

Reply: as `calls`.

In version 1 a request with no `call` takes its call id from the request's own `id`. That is kept for old clients. Version 2 needs `call`.

That is revision 1 of `detail`, and what a request with no `rev` gets. It holds the first 24 KB of the call's output, and its fields are inside the script's lines.

**Revision 2** answers the call in named fields, and its whole output in pages. A client sends `rev: 2` when `hello` lists `detail` at revision 2 or higher. A server from before it ignores `rev` (version 1) and answers revision 1, so a client checks `hello` first. The mod's Inspector detail does: it reads a call first with revision 1, then pages a long result with revision 2 (`main.js` `pageRead`), 65,536 bytes a page as the reader scrolls and 524,288 for Copy.

| Request field | Value |
| --- | --- |
| `rev` | `2`. |
| `call` | The call's id. Needed: revision 2 never reads the request's `id` for it. An id with a character no call id has (a space, a quote) answers `bad_request`, and so does an agent whose calls are not read (`cursor`). |
| `tail` | Optional boolean, as in `calls`. |
| `next` | Optional. `null` or left out for the first page, else the `next` of the page before. |
| `from` | Optional. `"end"` answers the last page on its own: the end of the output, as many bytes as fit. `"start"`, or left out, is the first page. Not sent with a `next`. |
| `max` | Optional. The reply's limit in bytes, an integer from 65,536 to 1,048,576. |

Reply:

| Field | Value |
| --- | --- |
| `call` | The call's id. |
| `name` | The tool's name (`Bash`, `Read`), or `null`. The server takes it from the session it holds, so `open` the session first: for a session it does not hold, `name` is `null` and the other fields are still given. |
| `state` | `ok` (it has a result that did not fail), `failed`, `unknown` (a result that does not say), `pending` (the call is in the transcript and its result is not yet) or `none` (the transcript has no such call). |
| `input` | The call's input as text: a shell call's command, a text input as it is, else the input as JSON. At most 16,384 characters, and for `opencode` its first 400, the only input that reader gives. `null` when the call was not found. |
| `input_chars`, `input_cut` | The whole input's length in characters, and whether `input` is less than all of it. Both `null` when the reader gives no whole input (`opencode`). |
| `started_ms`, `ended_ms` | When the call and its result were written, in milliseconds since 1970, each `null` when not known. |
| `duration_ms` | The agent's own figure for how long the call ran when it records one, else `ended_ms` less `started_ms`, else `null`. |
| `lines` | How many lines the whole output has. 0 with no result. |
| `missing` | The transcript is not there. Not an error, as elsewhere. |
| `output` | This page of the output, as text. |
| `at`, `of` | The page's place in the output and the whole output's size, both in UTF-8 bytes. |
| `next` | A token for the page after this one, or `null` on the last page. |

Pages are cut by bytes so that no reply passes the limit, and never inside a character: a page ends before a character that would not fit whole, and the next page starts with it. Join the pages' `output` in order for the whole text. A `from: "end"` page ends where the output ends and has `next: null`. Its `at` says where it starts, which is not where a page reached with `next` would start.

The server reads the whole output once and keeps it for the later pages, so every page of one pull is of one version of the output. It keeps the results of four calls, and at most 64 MiB of output between them: past that the one asked for longest ago goes first. The newest is kept whatever its size, so one result over 64 MiB is held on its own. It lets go of one no request asked for in 10 minutes. A call with no result yet is not kept, and is read again on each request. A `next` token of another server run, of another call, or of a result it no longer keeps answers `bad_cursor`: start over with no `next`. A first page, or a `from: "end"` page, reads the transcript again unless the call had its result and the file has not changed since.

When the fields alone would leave a page less than 8,192 bytes (a long input with a small `max`), `input` is cut further and `input_cut` is `true`. When they leave no room for even one character of the output (a call id about as long as `max`), the answer is `internal`.

### `follow`

Waits for the session to change: a long poll.

| Request field | Value |
| --- | --- |
| `cursor` | The client's cursor. Needed. |
| `wait_ms` | How long to wait, an integer from 0 to 25,000. Needed. |
| `page` | Optional. Send the turns that changed with a `change`, at most this many bytes of them, an integer from 65,536 to 983,040. It saves the round trip of the `turns` request that comes next. |

Reply: `woke`, `cursor` (the session's cursor now), `count`, `fresh` and `replaced` (the request's cursor was stale). With `page` in the request, a `change` whose cursor was not stale also has `page`: what `turns` answers to `since: <the request's cursor>` with `max` set to `page`. Its `next` and `big` turns are followed as a `turns` page's are. When it is missing or null, pull with `turns`.

| `woke` | Meaning |
| --- | --- |
| `change` | The session moved past the cursor, or the cursor was stale. Pull with `turns`, unless the reply has `page`. |
| `missing` | The transcript went away while waiting. |
| `new` | Other transcripts appeared in the session's folder. `fresh` lists their paths. Not for `opencode`. |
| `timeout` | Nothing happened within `wait_ms`. Ask again. |

The server reads what is on disk before it waits, so a cursor behind the file answers `change` at once. With `wait_ms` 0 the answer can be `timeout` before that read ends. Read `replaced` and compare the cursors in that case.

### `search`

Looks through a session's turns for some words, as the mod's own search does: the turns that hold them, oldest first. It has a version of its own, `sv`, now 1, which hello gives in `methods`.

| Request field | Value |
| --- | --- |
| `q` | The words, a string that is not empty, of at most 1,024 UTF-8 bytes. |
| `stream` | A name for the searcher (one search field), a string of at most 256 UTF-8 bytes. |
| `seq` | An integer from 0 that orders the stream's searches. The same `seq` again is the same search's next page. |
| `after` | Optional. The `next` of the page before; none for the first page. |
| `limit` | Optional. The most matches in a page, an integer from 1 to 20,000. 2,000 when not given. |
| `since` | Optional. The `cursor` of an earlier result's first page. The server then looks only at the turns that changed after it and the ones after them. |
| `senders` | Optional, revision 2. The client's sender rules, a list (see "Sender rules"; `[]` for none). The reply then says which matches are hidden, by these rules and not the session's. They mark nothing and are kept for no later request, so send them with every page. After a change of them, search again with no `since`. |
| `sv` | Optional. The search version the client speaks. Any other than the server's is refused with `bad_version`. |
| `wait_ms` | Optional, as in `open`. |

| Reply field | Value |
| --- | --- |
| `sv`, `q` | The search version, and the words as sent. |
| `matches` | A list of `{ n, in }`: the turn's number, and where the words are (`turn`, `answer` or `question`). When the request gave `senders`, a turn that is an agent message with no reply of its own by those rules also has `hidden: true`: the pane does not show such a turn while agent messages are hidden. |
| `count` | How many matches this page holds. |
| `from` | How many of the session's oldest turns the search left out. 0 for a search of the whole session. With `since`, keep the earlier matches up to turn `from` and take the reply's for the rest. |
| `scanned` | The last turn looked at. |
| `turns` | How many turns the session has. |
| `next` | The `after` of the next page, or `null` at the end. |
| `cursor` | The session's cursor when the page's scan started. |
| `changed` | The session moved on under the page's scan. See "A session that changes" below. |
| `loaded`, `missing` | As in `open`. A result with `loaded` false is not of the whole session. |
| `partial` | `true` when the request had a `deadline_ms` and the answer is not whole. With a `next`, send it as `after` for the rest. With no `next`, every turn read so far was looked at, but the file was not read to its end: search again. Each search reads what is new first, so give that one a longer `deadline_ms` and `wait_ms`, or none: with one shorter than the read, every answer is partial. |

A search with a higher `seq` on the same `stream` ends every older one still running there. The older one answers `cancelled`, and so does a request that arrives with a `seq` under the stream's newest. A `since` from another server run, or from before the session was read again, gets a search of the whole session (`from` 0).

**A session that changes.** A result of several pages can be of several states of the session. `changed` says so for one page. Between two pages the sign is `cursor`: the later page's differs from the first page's. In both cases:

1. Follow `next` to the end first.
2. Then search again with `since` set to the first page's `cursor`, and take the reply as `from` says.

Do not use the `cursor` of a result you did not follow to its end as `since`. The turns after its last page were never looked at, and that search leaves them out.

### `cancel`

Ends a request this connection has in flight.

| Request field | Value |
| --- | --- |
| `target` | The `id` of the request to end. |

Reply: `target` and `found` (whether a request with that id was in flight on this connection). The ended request still gets a reply of its own, the error `cancelled`, and it comes after `cancel`'s reply. So `found: true` means the request is being ended, not that it has answered: wait for its own reply before using its id again. When one id is out more than once, all of them end.

`found: false` is not an error: the request may have been answered a moment before. A request of another connection is never found. A subscription is ended with `unsubscribe`, not with `cancel`.

### `ledger`

Answers the Inspector's rows, totals and filters for one session, made by the code the mod's own Inspector uses (`core/ledger.js`). The rows are plain JSON with the fields listed here, not the mod's wire form. The op has a version of its own, `lv`, now 1, which hello gives in `methods`.

The list has one heading row for each turn, then one row for each step of that turn (the prompt, each text the agent wrote, each call, the reply), oldest turn first. Pages come from the list's end: the first page holds the newest rows, and each `next` brings the rows before them. Inside a page the rows are in the list's order, so a client puts each new page in front of what it holds. A page can start with a turn's steps and leave that turn's heading for the next page.

| Request field | Value |
| --- | --- |
| `filter` | Optional. An object with any of the keys `input`, `model`, `tools`, `failed` and `user`, each a boolean. `input`, `model` and `tools` set to `false` leave that lane's rows out. `failed` set to `true` lists only failed calls, and `user` only the user's messages. Not both. A key not given is as with no filter. |
| `limit` | Optional. The most rows in a page, an integer from 1 to 5,000. 500 when not given. |
| `max` | Optional. The reply's limit in bytes, as in `turns`. |
| `next` | `null` for the first page, else the `next` of the page before. Send the same `filter` and `going` with every page of one pull. |
| `going` | Optional boolean. The newest turn is running: the agent's process is alive and at work. The server cannot know this, so the client says it. Then a call with no result yet is `running`, not `noresult`. The server takes it only when the session is read to its end (`loaded`) and its newest turn has no end. `false` when not given. |
| `lv` | Optional. The ledger version the client speaks. Any other than the server's is refused with `bad_version`. |
| `wait_ms` | Optional, as in `open`. Used on the first page only. |

| Reply field | Value |
| --- | --- |
| `lv` | The ledger version, 1. |
| `rows` | The page, in the list's order. See the two tables below. |
| `count` | How many rows the page holds. |
| `totals` | The whole session's numbers, whatever the filter and the page: `turns`, `steps`, `calls`, `failed`, `input`, `model`, `tools` (the rows in each lane), `user`, `agent` (the messages from each), `tokens`, `worked` (milliseconds), and three lists of row keys: `fails` (the failed calls), `users` (the user's messages) and `partial` (the headings of turns with calls the reader did not keep). The three lists are `null` when the totals would take over a quarter of the reply's limit (`max`), so a very long session's pages keep their room for rows: page with the `failed` or the `user` filter for those rows. |
| `filter` | The filter as applied, with all five keys. |
| `listed` | How many step rows the filter lists in the whole session. |
| `of` | How many rows the filtered list has, headings included. |
| `next` | The `next` of the page before this one in the list, or `null` when the page reaches the oldest row. |
| `seq` | The session's `seq`, as in its cursor. When a later page's `seq` is not the first page's, the session moved while it was paged: pull again from `next: null` for the newest rows. |
| `partial` | `true` when the rows were not all made within this request. See below. |
| `loaded`, `missing` | As in `open`. With `loaded` false the rows are of the part read so far. |

The server makes a session's rows once and keeps them until the session changes, for every client and whatever `going` says (only the newest turn's rows differ with it). After a change it makes again only the rows of the turns that changed. It makes at most 2,000 turns' rows in one request. When that is not all of them, the reply has `partial: true`, no rows, `totals`, `listed` and `of` set to `null`, `built` and `turns` (how many turns are done, and how many there are) and a `next`. Send the request again with that `next` until `partial` is `false`. The server goes on only when asked, so a client that stops asking has cancelled the work.

A `next` from another server run, or from before the session was read again from the top, answers `bad_cursor`. Start over with `next: null`.

Every row has these fields:

| Row field | Value |
| --- | --- |
| `kind` | `trh` for a turn's heading, `tr` for a step. |
| `key` | The row's name, the same each time the row is made: `0:<n>` for a heading and `tr:0:<n>:<i>` for a step (`<i>` is the step's place in its turn, or `stop` for the row of an interrupted turn). The `0` is the session's place: the server lists one session. |
| `si` | The session's place, 0. |
| `n` | The turn's number, from 1. |

A heading (`trh`) also has:

| Row field | Value |
| --- | --- |
| `ts`, `t0` | When the turn started, in milliseconds since 1970, or `null`. |
| `span` | Milliseconds from the start to the turn's last recorded event, or `null`. |
| `seen` | `true` when the agent does not write when its turns end (Cursor), so a turn's length is only what the server saw. The time worked in `totals` leaves such a turn out, and so does the timeline. Absent otherwise. |
| `total` | Milliseconds the turn took, for a turn that ended or was interrupted, else `null`. |
| `tokens` | The turn's tokens. |
| `calls`, `fails` | Its calls, and how many failed. |
| `cnt` | Its rows by lane: `steps`, `input`, `model`, `tools`, `failed`, `user` and `agent`. |
| `failKeys`, `userKeys` | The keys of its failed calls and of the user's messages. |
| `going` | The turn is running (the request said `going` and this is the newest turn). |
| `timed` | Its steps have times. When `false` every step's `start` and `dur` is `null`. |
| `interrupted` | The turn was interrupted. |
| `agent` | The prompt is not the user's: another agent sent it, or a sender rule marked it (its step has `rule`). |
| `stale`, `lastAt` | The turn has no end and is not running, and when its last event was recorded (milliseconds since 1970, else `null`). |
| `reading` | The session is still being read and this is the last turn read so far. |
| `partial` | The turn has calls the reader did not keep, so `fails` is a least count. |
| `dropped` | How many of its texts the reader dropped. |

A step (`tr`) also has:

| Row field | Value |
| --- | --- |
| `lk` | The kind of step: `you`, `agent` or `context` (lane `input`), `text` or `reply` (lane `model`), `tool`, `failed`, `running`, `noresult`, `subagent` or `more` (lane `tools`), or `stop`. |
| `text` | The row's words: the prompt's outline, a text's first line, a call's input. |
| `tool` | The tool's name for a call, else `null`. |
| `status` | A word for the call's outcome (`failed`, `running`, `no result`, `results not kept`), else `null`. |
| `start` | Milliseconds from the turn's start, or `null`. |
| `dur` | Milliseconds the step took, or `null`. |
| `startQ`, `durQ` | The start, or the time taken, is not recorded. |
| `failed` | The call failed. |
| `unsaid` | `true` for a call that ended where the session does not say whether it failed. |
| `call` | For a call: its id, for `calls` and `detail`. |
| `out` | For a call: the first line of its result, when the reader kept one. |
| `by` | For a `text` or a `reply`: the model response that wrote it. A string is that response's id, the key of its count in the turn's `usage` (which may not hold it: a response with no count); a number is its place among the turn's token counts (the values of `usage`, in order), for an agent whose session does not name a text's response. Left out when the session does not say. |
| `sub` | For a subagent call: `{ "state", "tokens", "span" }`. `span` is the time in ms from the call's line to its result's, or `null` when either has no time; the row's `dur` is the subagent's own figure for its run where it gave one, which can be longer. A row from a server before `span` has none. `"bg": true` (left out otherwise) marks one started in the background with no figure of its run: its `dur` is `null`, and the time from its call to its result is not its run's. |
| `sender` | For a prompt from another agent, or one a sender rule marked: the sender's name, else `null`. |
| `rule` | `true` for a prompt typed in the terminal that a sender rule marked as an agent's. A row from a server before this field has none. |
| `notice` | `true` for a turn that started by itself (a task notification, a goal, a Pi extension's message). |
| `open` | `true` for a call with no result yet. |
| `noResult` | `true` for a subagent whose outcome was not recorded. |
| `lastAt`, `interrupted` | For a call with no result in a turn that is not running: the turn's last recorded event, and whether the turn was interrupted. |
| `reading` | `true` for a call with no end yet in a session still being read. |

The fields from `call` on are there only when they apply. A row too large for a reply comes as `{ "kind", "key", "n", "big": true }`.

### `senders.check`

Counts the typed turns one sender rule matches, so a client that shows a rule's count does not walk the turns itself. The rule is tried alone: the session's own rules are not read and nothing is marked.

| Request field | Value |
| --- | --- |
| `rule` | One rule, as in a `senders` list (see "Sender rules"). Its `on` is not read. |
| `from` | Optional. The turn's number to start from, 1 when not given. |
| `max` | Optional. The most turns to read in this request, an integer from 1 to 10,000. 10,000 when not given. |
| `wait_ms` | Optional, as in `open`. Used only while the session is not read to its end. |

Reply: `hits` (the typed turns the rule matches), `of` (the typed turns read), `last` (the number of the newest turn that matches, or `null`), `next` (the turn to go on from, or `null` when the last turn was read), `count`, `loaded`, `missing` and `cursor`.

One request reads at most `max` turns and stops after about 25 ms of matching, since a rule can take many steps on a prompt. When `next` is not `null`, ask again with `from` set to it, add up `hits` and `of`, and keep the last `last` that is not `null`. A reply with `loaded: false` counted only the turns read so far, also when its `next` is `null`: drop what was added up and count again from the start once an `open` or a count answers `loaded: true`.

A rule that would not run (no prefix or pattern, both, a pattern that is refused) answers `bad_request`, with the reason in the message.

### `image`

Answers one page of a pasted image of a prompt, so a client on another machine can keep the image. The transcript holds each image inside the prompt's own line. The server finds that line by its id and asks nothing of the session it holds. For `claude`, `codex` and `pi`.

| Request field | Value |
| --- | --- |
| `u` | The prompt's line: a turn's `imgLine`. Letters, digits, `-` and `_`, at most 200. |
| `i` | Which of the prompt's images, from 0, in the order of the turn's `images`. |
| `at` | Optional. The byte of the image to start at. 0 when not given. |
| `max` | Optional. The most bytes of the image in the reply, an integer from 3,072 to 720,000. 393,216 when not given. The server rounds it down to a multiple of 3, so the pages' base64 texts join into one. |

Reply: `u`, `i`, `count` (the prompt's images), and for an image that has bytes `mt`, `of`, `at` and `data`.

| Field | Value |
| --- | --- |
| `mt` | `image/png`, `image/jpeg`, `image/gif` or `image/webp`: what the image's first bytes say, not what the transcript calls it. |
| `of` | The image's size in bytes. |
| `at` | The byte this page starts at. |
| `data` | Base64 of the bytes from `at`. Ask again with `at` plus the bytes received until `of` is reached. |
| `gone` | `true` in place of the four fields above: the image was a file a paste named (Pi), and the file is no longer there. |
| `none` | `true` in place of them: the block is not one of the four kinds, has no data, or is over 52,428,800 bytes. |

An `i` past the prompt's last image answers `bad_request`. A prompt whose line is not in the transcript, or an agent whose images are not served, answers `read_failed` with `retry` `no`: asking again will not help. A transcript that could not be searched answers `internal`, which may pass on another try.

The server keeps a prompt's decoded images for two minutes after the last request for them, so later pages do not read the transcript again.

### `thinking`

Answers what the model thought in one turn, for the Inspector's Thinking tab or any client that shows thinking beside a turn's steps. A session as `open` and `turns` give it holds no thinking, to keep it small, so the server reads the transcript again for this, with the reasoning kept (`core/thinking.js` `readThinking`): from the turn's own first line where `ts` is a line's time, else from its start to the turn. It asks nothing of the session it holds and keeps nothing afterwards. For `claude`, `codex`, `pi` and `opencode` (with its `db` and `oid`): any other `harness` answers `bad_request`.

| Request field | Value |
| --- | --- |
| `ts` | Optional. The turn's start as a turn carries it (`ts`), in milliseconds since 1970. |
| `prompt_head` | Optional. The first 2,000 characters of the turn's prompt (hello's `prompt_chars`), or the whole prompt when it is shorter. |
| `n` | Optional. The turn's number from the session's first turn, from 1. |

One of the three is needed. A turn is found by `ts` and `prompt_head`, whichever are given, and among several such turns by `n`: the one at that place, else the first after it, since a read with reasoning can hold a turn that `turns` does not. With `n` alone it is the turn at that place.

Reply:

| Field | Value |
| --- | --- |
| `found` | Whether the transcript has the turn. |
| `missing` | The transcript is not there. Not an error, as elsewhere. |
| `cells` | The turn's thinking, in order: `{ "cell", "text", "held" }`. `cell` is the step's place in the turn as the ledger numbers its rows (the prompt is 0, then each text, each call a step names, one for the calls it only counts, and the reply). `text` is the thinking before that step, and for a text also what came between it and its first call. `held` counts blocks the agent withheld (encrypted or empty in the transcript). A step with no thinking has no entry. |

One answer carries at most 300,000 characters of thinking as JSON text, and the cells with their own fields at most 1,000,000 bytes, so the reply stays under its limit. Past either a cell has `"cut": true` and what fitted of its text, and the cells after it have no text. A turn with more cells than fit even with no text answers `internal` with `retry` `no`: read its transcript instead.

The request carries only the start of the prompt, so two turns with one `ts` whose prompts differ after their first 2,000 characters are the same turn to the server: a client that holds both reads the transcript itself, as the pane does.

With `ts` a late turn of a long session takes about a second. With none, or a `ts` no line has, it takes as long as reading the transcript to the turn. `deadline_ms` and `cancel` end the read.

### `steps`

Answers what a subagent did, for the Inspector's Steps tab: the subagent's own transcript, read as its steps (`core/steps.js`). For `claude`, whose subagents write `<session>/subagents/agent-<id>.jsonl` beside the session: any other `harness` answers `bad_request`. A forked subagent's transcript begins with copies of the session's records, under the same uuids, and its steps begin after them. It asks nothing of the session the server holds.

| Request field | Value |
| --- | --- |
| `file` | The session's transcript, as for every op, not the subagent's. |
| `agent` | The subagent's id, as the session gives it on the call's result. Letters, digits, `-` and `_`, at most 80. |

Reply:

| Field | Value |
| --- | --- |
| `missing` | The subagent's transcript is not there, or is a link, or its folder is not really the session's `subagents` folder. |
| `total`, `calls`, `fails` | The whole run's steps, calls and failed calls. |
| `ended` | The transcript's last record ends the run. |
| `steps` | The newest steps, oldest first, 200 at most (hello's `steps_max`): `{ "kind", "name", "text", "took", "failed", "open" }`. `kind` is `text` or `call`; `name` is the tool's name (`Text` for a text); `text` is the step's first line, at most 200 characters; `took` is a call's time in milliseconds, or `null`; `open` is a call with no result yet. Texts with no call between them are one step. |

The server keeps the read of the last four subagents asked for, so a second request for a running one reads only what was added. It reads the whole transcript on the first.

### `export`

Answers the session in the trajectory form: ATIF (Agent Trajectory Interchange Format), version 1.7, the format the Harbor project uses. It is the session `core/atif.js` writes on the command line for the same file: every step, each call with its whole input and its result (up to 4,194,304 characters, then a marker with the whole length), and the subagents' own trajectories. The server runs that same code, in a process of its own. It asks nothing of the session the server holds, and its temporary files are gone when it ends.

**An export is as sensitive as the transcript.** Whatever a tool printed, a secret included, is in it.

| Request field | Value |
| --- | --- |
| `reasoning` | Optional boolean, on the first page. `false` leaves the model's reasoning out, as `--no-reasoning` does. |
| `next` | `null` or left out for the first page, else the `next` of the page before. |
| `export`, `part`, `at` | For a part too large for a page (below). |
| `max` | Optional. The reply's limit in bytes, an integer from 65,536 to 1,048,576. |

Reply:

| Field | Value |
| --- | --- |
| `export` | The name of this export, a string to send back with `part`. `null` when there are no turns. |
| `trajectory` | On the first page the whole trajectory, with this page's steps in its `steps`. On a later page an object with `steps` only. |
| `first` | The `step_id` of the page's first step, `null` when there are no turns. |
| `count` | How many steps the whole trajectory has. Step ids run from 1 to `count`. |
| `big` | The names of the trajectory's fields with over 4,096 bytes of JSON, which are left out. Each is `null` in the first page's `trajectory`. Often `subagent_trajectories`. |
| `next` | A token, or `null` on the last page. |
| `missing` | The transcript is not there. |

A client that puts the later pages' `steps` after the first page's, and each part in its place, has the export, its fields in the order the command line writes them. A session with no turns answers `trajectory: null` and `count: 0`, as does one that is `missing`.

**A part left out of a page.** A step too large for the page it would be on, at the request's `max`, comes as `{ "step_id": 7, "big": true }`. Ask for it with `export` (the page's), `part: 7` and `at: 0`, and for a field in `big` with `part` its name. The reply has `export`, `part`, `json` (a piece of the part's JSON text), `at` (where the piece starts) and `of` (the whole text's length), counted in UTF-16 code units as for `turn`. Join the pieces until their lengths add up to `of`. A `part` the export does not have answers `bad_request`.

Every page and part of one export is of the session as it was at the first page. The server writes one export at a time, and a second request waits for the first. It keeps the last two exports that have more to give, each for two minutes after its last request, and only the newer of the two when they hold over 67,108,864 characters between them. After that, `next` and `part` answer `bad_cursor`. An export may take ten minutes to write, and answers `read_failed` after that. A client that waits less sends `deadline_ms`, and gets `timeout`: the next request starts again from nothing. An export ends when the connection that asked for it closes.

An export of over 268,435,456 characters answers `read_failed` with `retry` `no`: write that one with `core/atif.js`. When the calls' inputs and results could not be read, the export comes without them, and its `notes` say how many calls that is.

### `pins`

Answers the pins this machine keeps for a session: the mod's own, from `data/agent-threads/pins.json` in Herdr's folder (`HERDR_APP_HOME`, or `~/.config/herdr-app`). That is the folder the server was started with: a user's daemon is one for every Herdr of theirs with the same version of the mod, so with a second Herdr in a folder of its own it answers from the folder of the one that started it. The file is read again for each request, so the reply has what a pane saved a moment ago. It asks nothing of the session the server holds, and the transcript need not be there.

| Request field | Value |
| --- | --- |
| `on` | Optional. For a session on another machine whose pins are kept here: that machine's name, as the mod knows it, at most 256 bytes. `file` is then the path there. |

Reply:

| Field | Value |
| --- | --- |
| `pins` | The session's pins, in the order they were pinned, an empty list when it has none. |
| `version` | What the list is, as a string. The same pins have the same version, and any change gives another. |

A pin:

| Field | Value |
| --- | --- |
| `id` | The turn it is on: the prompt's time in seconds, a hash of its text and a count for repeats, with `\|` between. A turn that began by itself has `w:` and its kind in place of the hash, and one with no time has `-` for the seconds. An `export` gives each turn's as `extra.turn_id`. A turn's number can change, its id does not. |
| `n` | The turn's number, as a pane last saw it. `null` for a pin made while the pane held only the session's end, until a pane knows the number. |
| `text` | The first line of the prompt, at most 80 characters. |
| `at` | When it was pinned, in milliseconds. |
| `seen` | How much of the turn the person had seen: `len`, the reply's length, and `fu`, its follow-ups. A longer reply is new to them. |
| `anchor` | Where in the turn they were reading, in the pane's own names: `[part, place]`, or `["head"]` for the turn's heading. `place` may be `null`. Left out when the pane has no place for it, and then it is the turn's top. |

### `pins.save`

Changes a session's pins: the list sent takes the place of the one the client read. It is refused when the pins changed since. Open panes show a save within a second or so: they watch the folder `pins.json` is in. When that file is a link to one in another folder, a pane shows the save the next time it reads the file.

| Request field | Value |
| --- | --- |
| `on` | Optional, as in `pins`. |
| `version` | The `version` the client read the pins at. |
| `pins` | The whole list as it is to be, 0 to 7 pins (hello's `limit`) and at most 65,536 bytes of JSON, each pin nested at most 8 levels deep. Each has `id`, `n`, `text`, `at` and `seen`, and may have `anchor`, as `pins` gives them. No `id` is in it twice. A field this page does not name is kept, so send back a pin as you read it. |

Reply: `pins` and `version`, as they are now.

When the pins are at another version the error is `conflict`, whose `version` field says which. Read them again, put the change in, and save at that version.

This is the one op that writes a file of a person's, and `pins.json` is the only one it writes, with a lock beside it for a moment. The other sessions in it stay as they are, except that those with no change for 90 days are left out, and those past the 200 changed last, as in a pane's own save. A machine with no Herdr folder answers `bad_request`. A pins file that does not parse, or cannot be read or written, or is a link to a file that is not there, answers `read_failed` and is left alone.

**The lock.** A save holds a lock while it reads, compares and writes: the folder `pins.lock` beside `pins.json`, with one empty file in it that names its holder. A server of another version of the mod and the panes take the same one, so they write one after the other. A save waits up to 8 seconds for it and then answers `read_failed` with nothing changed. A save cancelled while it waits changes nothing either. A lock over 5 seconds old was left by a program that ended, and is cleared. A save that was held up that long looks whether the lock is still its own just before it writes, and begins again when it is not.

**What the version does not cover.**

- A pane saves without a version: what changed in it goes on top of what the file holds, pin by pin and field by field. When a pane and a client change the same field of one pin, the later save has it. Scrolling in an open pinned turn changes the pin's `anchor`.
- A pane that does not get the lock within a second saves without it, so that it never waits long. A pane or a server that is held up for over 5 seconds while it has the lock can lose it. In both cases two programs can write in the same moment, and one of the two saves can then be lost, the client's or the pane's.

### `locate`

Answers which session an agent process is in, for a client that knows the process and not its transcript: the lookup a pane runs for its own terminal (`core/locate.js` `findSession`). The client says what it knows of the process, and the server looks at the processes and the agents' folders of its own machine and user. It opens no session (send `open` with what it found), writes nothing, and reads no process's environment.

| Request field | Value |
| --- | --- |
| `harness` | Optional. The agent that runs: one of the `harness` values above. `null` when none does: the folder's Claude Code sessions are then only choices. |
| `pid` | Optional. The process, an integer from 1 to 2,147,483,647. Without one, or with one that is gone, the session can still be named: by Claude Code's record of that `pid`, which stays after a process that was killed, by `argv`, or by `title`. When none of them names it, the folder's newest is a `guess`, with the `choices`. The same goes for a machine that does not tell how long the process has run, or which other agents run in the folder (no `ps`, `pgrep` or `lsof`). Codex is found by the files its processes hold open, so without `ps` or `lsof` a Codex session that `argv` does not name is `pending`. |
| `folders` | Optional. The folder it runs in, then every other spelling of it (`/tmp/x` beside `/private/tmp/x`): at most 8 absolute paths. |
| `argv` | Optional. Its command line, at most 256 strings. |
| `title` | Optional. The terminal's title, which names OpenCode's session. |
| `current`, `shown`, `left` | Optional, for a client that shows a session of this process already: its `id`, its file (an absolute path), and the file the client left for it when it came to it as a copy. |
| `labels` | Optional boolean. With `false`, the choices of Claude Code and Codex have no `label`: the server reads the start of each file for one, which a client that draws no names can save. |

Every text is at most 4,096 characters with no control character (hello's `text_max`; `folders_max` and `args_max` are the two counts). Anything else answers `bad_request`. Of `argv` only options and what they name are read, so a client puts an empty string in the place of an argument that breaks these rules, such as a long prompt.

Reply, with every field always there and `null` where it says nothing:

| Field | Value |
| --- | --- |
| `kind` | `found`; `pending` (the agent runs and has not written its session yet: watch `watch`, or ask again); `none`. |
| `file`, `id` | The session, when found. A `pending` one can have its `id` already, as when the file `pi --session <path>` names is not there yet. An OpenCode file is `<database>#<session id>`: `open` takes the two halves as `db` and `oid`. |
| `via` | What named it: `record` (Claude Code's own record of the process), `argv`, `attach` (a `claude --bg` session), `open file`, `daemon` (a file Codex's daemon holds), `title`, `folder` (the only agent there), `cwd` (the newest in the folder). |
| `guess` | Whether another session could be the one. |
| `unsure` | Whether it is a `guess` only because the server could not tell how long the process has run, or which other agents run in the folder. A client that sees more of the machine can look for itself then. |
| `choices` | The sessions it could be, newest first, 20 at most (hello's `choices_max`): `{ "id", "file", "mtime", "size", "label" }`. `mtime` is the last write in milliseconds since 1970, `size` is in bytes or `null`, and `label` is the first 100 characters of the session's title or first prompt, or `null` when it has neither or they could not be read. For Claude Code and Codex only the first 256 KiB of the file are looked at. Empty when nothing is in doubt. |
| `watch` | For `pending`: the folder its file will be written in. |
| `moved`, `copied`, `left_id` | Claude Code goes on in a copy of a session under a new id after a login to another account. The session of the id in `current` is never a copy, however `shown` is spelled. `moved`: what was found is `shown`, gone on in a copy (or back in `left`). `copied` says how it was seen: `named` (the record names the copy), `left` (it still names the session that was left, `left_id`) or `back`. |
| `tried` | What was looked at, in order, for a person: `{ "what", "detail", "ok" }`. With `at`, a time in milliseconds that ends the detail, for the client to write in its own clock. |

`deadline_ms` and `cancel` end the scripts it runs. A script that ran too long, was killed, could not start or failed answers `read_failed`, never `none`. Only a `label` is left out instead.

### `agents`

Answers a session's subagents and teammates, and its workflow runs, from the files Claude Code keeps beside the transcript (`<session>/subagents`). For the `harnesses` of its entry in `capabilities`; any other `harness` answers `bad_request`. It asks nothing of the session the server holds, reads only the end of each agent's transcript, and reads a file again only once it has changed. A link in place of a transcript or of one of the folders is left out.

Codex writes each subagent as a session of its own, a rollout file in the same day folders whose first line names the thread that started it. So for `codex` an agent has `file`, and is read as any session, by that file and with no `agent`. The list has the subagents of its subagents too, and no `runs`. Reviews and compactions, which Codex runs in threads of their own, are not among them, and neither are a subagent that was archived when its session was not (or the other way round) and one whose file Codex has compressed (`.jsonl.zst`). One taken back to an earlier point days after anything else of the session was written is listed with its older file.

An OpenCode subagent is a session of its own too, in the same database, with the one that started it as its parent. For `opencode` an agent is read by its `id` as the `oid` and with no `agent`; the list again has the subagents of its subagents and no `runs`.

| Request field | Value |
| --- | --- |
| `run` | Optional, for `claude` only. A workflow run's name, as `runs` gives it: the reply then has that run's agents and no `runs`. Letters, digits, `-` and `_`, at most 80. |
| `limit` | Optional. How many agents and how many runs to list, the newest by the last write to their transcripts, from 1 to 500. 200 when not given. |
| `age` | Optional (revision 4). How long the program that runs the session has run, in milliseconds. An agent with no end on disk that wrote last before that program began, or a workflow run nobody wrote in since, was cut off: it is `stopped` and not `open`. 5 seconds are allowed for a line written late. It is measured anew for each request, and with two programs on one session it is that of the older one. Only for a program that does the session's work itself, not for a terminal that shows what another process runs. An OpenCode 2.x session is always one of those, so for it `age` changes nothing. |

Reply:

| Field | Value |
| --- | --- |
| `now` | The server's clock, in milliseconds: how long ago a time in this reply was is counted from it, not from the client's clock. |
| `agents` | The agents, newest first. A workflow run's are not among them. A reply that would be over the limit in bytes has fewer. |
| `count` | How many there are in all. |
| `states` | How many of all of them stand how: `{ "open", "done", "failed", "stopped" }`. |
| `runs` | The workflow runs, newest first: `{ "run", "name", "state", "count", "states", "started", "at" }`. `name` is `null` when the files do not say it. `state` is `open`, `done`, `failed` or `stopped`; `count` is the run's agents and `states` how they stand, `started` when its first agent began (`null` when not known) and `at` when the last one wrote. |
| `run_count` | How many runs there are in all. |

An agent:

| Field | Value |
| --- | --- |
| `id` | Its id. The ops in `reads` take it as `agent`, and so does `steps` for one that is not in a run. For `codex` its thread's id, which no op takes, and for `opencode` its session's, which the other ops take as `oid` with the same `db`. |
| `file` | Only for `codex` (revision 3): its own transcript, an absolute path, which the other ops take as `file`. |
| `kind` | `subagent`, `teammate` or `workflow` (an agent of a run). |
| `name` | A teammate's name, a workflow agent's label, or what a subagent was started for. Its type, then its id, where the files have none. For `codex` the name its task was given, or its nickname, and for `opencode` its session's title. |
| `type`, `color` | The agent type it was started as, and a teammate's colour by name. `null` when not known. |
| `model`, `effort` | As its newest reply names them. `effort` is `null` when not known. |
| `up` | The id of the agent that started it, or `null` when the session did. |
| `call` | The id of the call that started it, or `null`. |
| `state` | `done`, `failed` (its last message is an error of the API or a refusal, or its run says so), `stopped` (a person stopped it, or its run, or with `age` its program, ended before it did) or `open`: nothing on disk says it ended. An `open` agent is at work only while the session is; in a session that has ended, or whose program was started again since (`age`), it was cut off. A teammate is `done` after each turn, and `open` again once it is written to. |
| `started` | When its transcript begins, in milliseconds, or `null` when not known: a fork whose transcript begins with a copy of its caller's has none. |
| `at` | When its last message was written, in milliseconds. |
| `last` | What it said last, `{ "kind": "text", "name": null, "text" }`, or the call it made after that, `{ "kind": "call", "name", "text" }`: the first line, at most 200 characters. For one that failed it is the reason, when its file or database has one. `null` when it has done nothing yet. |

## Sender rules

A sender rule marks a prompt typed in the terminal as a message from another agent, and names the sender. A client sends its rules as the list the mod keeps under `senders` in its settings file:

```json
[{ "name": "Relay", "prefix": "[{name}] " }, { "pattern": "^From (?<sender>[a-z-]+): ", "on": false }]
```

| Field | Value |
| --- | --- |
| `prefix` | Text at the prompt's start with one `{name}` in it, which is the sender. A rule has a `prefix` or a `pattern`, not both. |
| `pattern` | A JavaScript regular expression with a group named `sender`. |
| `name` | Optional. The rule's name, which a marked turn carries as `ruleLabel`. |
| `on` | Optional boolean. `false` keeps the rule from marking. |
| `example` | Optional. Not used by the server. |

A field of a rule that is `null` is read as not given, as in the settings file. A list of over 64 rules, an entry that is not an object, a text field that is not a string or is over 1,024 characters, or an `on` that is not a boolean answers `bad_request`, and the session's rules stay as they were. A rule of the right form that cannot run (a prefix with no `{name}`, a pattern that could take too long, a rule past the 20th) is left out, and an `open` names it in the reply's `notes`, as the mod's settings card does. The code that reads the rules is the mod's own (`core/senders.js`), so a prompt is marked the same by both.

A turn a rule matches has `sender` set to `{ "kind": "peer", "name": "relay", "rule": 1, "ruleLabel": "Relay" }` (`rule` is the rule's place in the list, from 1) and `agent` set to `true`. A turn no rule matches keeps `{ "kind": "you" }`.

The rules of an `open` belong to the session, not to the client or its connection (those of a `search`, or of a `turns` from the end, only decide that reply's `hidden`): the last `open` that sent `senders` sets them for every client of that session, and they last for the server's run, also after the server let go of the session and read it again. Sending `[]` takes the marks off. When the rules change, each turn whose sender changes takes the session's next version, so a client that holds a cursor gets those turns from `turns`, `follow` or its subscription like any other change. Sending the same list again changes nothing. An `open` waits for the marking and the read together at most `wait_ms`: turns still to be marked when it answers are marked after it, and come as changes too.

A session that no `open` sent `senders` for is not marked, and its replies are what they were before this field existed.

## The WebSocket

The machine's daemon also listens on a WebSocket, for a client on the same computer that cannot open a Unix socket (a Herdr mod is one). It carries every op above, one JSON message per text message, and three ops of its own that push a session's changes to the client, so the client does not ask with `follow`.

**Finding it.** The daemon listens on 127.0.0.1 only, on a port the system picks, and makes a token at random for each run. It writes them to a file only its user can read, and `sh mods/agent-threads/core/rpc.sh --ws` prints that file as one line:

```json
{ "host": "127.0.0.1", "port": 49152, "token": "…", "pid": 4242, "gen": "…" }
```

The call connects to the daemon's socket before it prints, so the file of a daemon that was killed is not given out. It exits 7 when no daemon answers.

**The first message** on a connection is `hello` with the token, `{ "id": "h", "v": 1, "op": "hello", "token": "…" }`. Any other first message, or another token, answers the error `bad_token`, and the server closes the connection. A connection that sends no good hello within 5 seconds of its handshake, or within 10 seconds of connecting, is closed too. `hello`'s reply names the server's process and run (`pid`, `gen`). When they are not the ones in the file, another program has the port of a server that is gone: close the connection and read the file again.

**Limits.** From its handshake up to its hello a connection may send 4,096 bytes in all, that message, its frames' heads and any pings included. At most 64 connections without a good hello stay open, plain HTTP ones counted: a new one closes the oldest. After it a message from the client may be 8,388,608 bytes (8 MiB). A longer one closes the connection with the code 1009, as soon as its length is announced. Replies keep the reply limit of a line, and a push is under it too.

### `subscribe`

Starts pushes for one session. A connection can hold several subscriptions.

| Request field | Value |
| --- | --- |
| `cursor` | A cursor or `null`: how far the client has read. With `null` the first push carries every turn. |
| `credits` | Optional. How many pushes the connection may have out that the client has not acknowledged, an integer from 1 to 6. 4 when not given. It is one number for the whole connection, and the last `subscribe` that gives it sets it. |
| `search` | Optional, or `null`. An object, `{ "q": "error" }`: push the matches of these words in place of the session's turns (see "A search's pushes"). Revision 2. |

Reply: `sub` (the subscription's number, for its pushes and for `unsubscribe`) and `credits` (the connection's number now). With `search` also `sv`, the search version.

A push follows whenever the session is past the subscription's cursor (with `search`, see "A search's pushes"):

```json
{ "v": 1, "push": 1, "sub": 1, "kind": "appended", "since": null, "ok": { } }
```

| Field | Value |
| --- | --- |
| `push` | The push's number on this connection, from 1, rising by one. It is what `ack` names. |
| `sub` | The subscription it is for. |
| `kind` | What happened, from the table below. |
| `since` | The cursor the push starts from: the subscription's cursor before it, or `null`. |
| `ok` | The push's content, by `kind`. |

| `kind` | Meaning | `ok` |
| --- | --- | --- |
| `appended` | The session has more turns than at the last push. A subscription's first push of turns is always this kind. | What `turns` answers for `since`: `session`, `count`, `turns`, `next`, `cursor`, `loaded`, `missing` and `replaced`. |
| `updated` | Turns changed and none was added. | As `appended`. |
| `replaced` | The subscription's cursor went stale. Drop what is held and pull every turn with `turns`. With `search` the push has every match itself. | `cursor` and `count`. With `search`, see "A search's pushes". |
| `new` | Other transcripts appeared in the session's folder. | `fresh` (their paths) and `cursor`. |
| `ended` | The transcript went away. | `cursor` and `missing: true`. With `search`, `cursor` is the subscription's own, and may be `null`. |
| `matches` | Only for a subscription with `search`: its matches, or what changed in them. | See "A search's pushes". |
| `failed` | Only for a subscription to one of a session's agents, forked from another, whose transcript is gone or cannot be read: which turns are the agent's own is not known. Sent once; the server keeps trying, and the turns come when it can read them. Not sent with `search`: such a subscription has no push until then. | `code` and `message`, as in an error reply. |

After an `appended`, `updated`, `replaced` or `matches` push the subscription's cursor is the push's `ok.cursor`. `new`, `ended` and `failed` leave it where it was. When an `appended` or `updated` push has a `next` that is not `null`, its turns did not all fit: pull the rest with `turns`, sending the push's `since` and that `next`.

The server sends a push only while the connection has credit, that is while fewer than `credits` pushes are unacknowledged. What changes meanwhile is not queued one push per change: the next push, once there is credit, carries everything since the subscription's cursor.

#### A search's pushes

With `search` a subscription follows one search in place of the session's turns. Its pushes are of the kinds `matches`, `replaced` and `ended` only. A client that wants the turns too, or a second search, holds a subscription for each. A client sends `search` only when hello gives `subscribe` as revision 2 or more. An older server ignores the field on version 1 and pushes turns (its reply has no `sv`), and on version 2 it refuses the request.

`search` has two keys, and any other is refused in both versions: `q`, the words, as in the `search` op, and `sv`, optional, the search version the client speaks (any other than the server's is refused with `bad_version`).

The `cursor` is `null`, or the cursor of the state the client's matches are of: the `cursor` of its last push, whatever its kind, or that of the first page of a `search` for the same words. With `null` the first push has every match, and is sent also when there is none. When the session moved past the cursor, a first push comes too, with a match changed or not. When it did not, nothing is sent until a match changes. For a transcript the server already knows to be gone nothing is sent until it is back, except that a stale cursor is answered with `replaced`.

The `ok` of a `matches` or a `replaced` push:

| Field | Value |
| --- | --- |
| `sv` | The search version. |
| `from` | `null`: the push names what changed since the last one, and what did not fit in it. A number: `matches` is every match after turn `from`. It is 0 for a push of every match, and higher for a client that came back with a cursor, when the turns up to it did not change. |
| `matches` | A list of `{ n, in }`, as `search` answers with no `senders` (a push does not say which matches are hidden), in order. With `from` `null`: the matches the client was not sent yet, and those whose `in` changed. |
| `gone` | The numbers of the turns that no longer match, in order. Empty when `from` is a number. |
| `count` | How many matches the whole session has. |
| `turns` | How many turns the session has. |
| `more` | `true`: not all of it fit, and the rest follows in the next pushes by itself, as credit allows. While the transcript is gone nothing follows; the rest comes once it is back. |
| `cursor` | The subscription's cursor from here on. With `more` it is still the one from before the push (`null` when there was none), so a client that subscribes again before the rest came misses nothing. |
| `loaded`, `missing` | As in `open`. With `loaded` false the matches are of the part read so far. |

To take a push: when `from` is a number, drop the matches held after that turn. Then drop those in `gone`, and put in those of `matches`, each in place of one held for the same turn.

A change of the session that changes no match gives no push, so a turn that grows and matches already gives none. Three pushes can come with no match changed: the first one, one that says `loaded` changed, and the last one after a `more` whose rest stopped matching. A push names at most 20,000 turns, which keeps it under the reply limit.

`replaced` says that the cursor was stale, or that the transcript was read again from its top. Its `from` is 0 and it starts every match over, so there is nothing to pull.

The server looks through the whole session once, for the first push, and after that only at the turns from the first one that changed. It looks only while the connection has credit.

### `ack`

Says the client has read every push up to a number, which gives the connection its credit back.

| Request field | Value |
| --- | --- |
| `upto` | A push's number, an integer from 0. Every push up to it counts as read. |

`ack` takes no `id` and has no reply. In version 1 that holds for a bad `upto` too. In version 2 an `ack` the server refuses (a bad `upto`, or a field `ack` does not have) answers `bad_request` with `id: null`, since an ack dropped in silence would stop the pushes with nothing to show why.

### `unsubscribe`

Ends a subscription.

| Request field | Value |
| --- | --- |
| `sub` | The subscription's number. |

Reply: `sub`. A number the connection does not hold answers the same.

A connection's subscriptions end when it closes, and so does every request it had in flight. A subscription's pushes carry the `v` its `subscribe` was sent in.

### Whether the client is there

The server ends after 10 minutes with no request, but not while it builds a search index, nor while a client that holds a subscription is there. A connection can stay open when the program behind it is gone: Herdr keeps the socket of a pane whose code was replaced. So when only subscriptions are left after those 10 minutes, and each of their connections said `answers: true` in its first `hello`, the server sends each of them

```json
{ "v": 1, "ask": "there" }
```

It is no reply and no push: it has neither an `id` nor a `push`, and its `v` is 1 also for a client that speaks version 2. Any message is an answer. The mod sends `{ "v": 1, "op": "ack", "upto": 0 }`, which acknowledges nothing and has no reply. One answer, a new request or a new subscription keeps the server for 10 minutes more. With none of them in 60 seconds it ends, as it does with no connection.

A client that did not say `answers: true` is never asked, and its subscription keeps the server for as long as it is connected.

## The wire form

A header and a turn are the mod's own objects (`newSession` and the turns `apply` builds in `core/turns.js`), written as JSON. JSON cannot hold some of their parts, so those are encoded as an object with one marker key:

| Marker | Stands for |
| --- | --- |
| `{ "$map": [[k, v], ...] }` | A Map |
| `{ "$set": [...] }` | A Set |
| `{ "$f32": [...] }` | A Float32Array (the loading chart's buckets) |
| `{ "$arr": [...], "$p": { } }` | An array that also has named keys, given in `$p` |
| `{ "$steps": [i, ...] }` | A turn's `finals`: each number is the place of the same object in the turn's `steps` |
| `{ "$num": "NaN" }` | `NaN`, `Infinity` or `-Infinity` |
| `{ "$u": 1 }` | `undefined` inside an array, a Map or a Set |
| `{ "$turn": n }` | In a header: turn `n` of the session |

A key of the data that starts with `$` gets one more `$` in front, so it never reads as a marker. `fromWire` in `server/protocol.js` decodes all of it, and `toWire` encodes.

A turn's `usage` holds its token counts by the id of the response each came with, and `usageLast` is the id of the count applied last, or `null` with none. A key of digits alone sorts first among an object's keys, so the last key is not always the newest count; a reader of a turn with no `usageLast` (one from a mod before it) takes the last key.

The header is every field of the session but its turns, its calls and the reader's working state (`DROP` in `server/protocol.js`), plus `openN`, the numbers of the turns still open. A client decodes the turns first, then the header with them.

## Errors

An error reply has a `code` from this list, a `message` for a person, and `retry`, which says whether to send the same request again: `no` (it would get the same answer), `later` (it may work in a while), or `restart` (start the pull over: `turns` with `next: null`, or `open`). Switch on `code` and `retry` only. A server from before `retry` leaves it out: treat that as `no`, except for `bad_cursor`.

| Code | `retry` | Meaning |
| --- | --- | --- |
| `bad_json` | `no` | The line is not JSON. The reply's `id` is null. |
| `bad_request` | `no` | A field is missing, of the wrong type or out of range, or in version 2 not one the op has. The message names it. |
| `bad_version` | `no` | `v`, or every version in hello's `versions`, is not one the server speaks. The error's `versions` field lists those it has. For `ledger`: `lv` is not the server's ledger version. |
| `unknown_op` | `no` | The server has no such op. |
| `bad_cursor` | `restart` | A `next` token of `turns` or `ledger` from another server run, or from before the session was read again, or of a `detail` result or an `export` the server no longer keeps. Start the pull over. |
| `read_failed` | `later` | The transcript's reader stopped. The message has its exit code and the start of what it said. With `agent`: that agent's transcript is not there. For `pins`: the pins file cannot be read or does not parse, and nothing is guessed from it, or the session's pins are over the reply limit. For `pins.save` also: the file cannot be written, another program held its lock all the time, or changed it at each of three tries. For `image`: the prompt's line or its images were not found, and `retry` is `no`. For `export`: it is too large for the server, and `retry` is `no`. |
| `internal` | `later` | A fault in the server. |
| `bad_token` | `no` | Over the WebSocket: the connection's first message was not hello with the server's token. The connection is closed. |
| `cancelled` | `no` | The request was ended by `cancel`, or its connection closed, or it was a `search` that a newer search on the same `stream` took the place of. |
| `conflict` | `restart` | A `pins.save` named a version that is not the pins' any more. The error's `version` field has the one they are at. Nothing was changed. Read the pins again. |
| `timeout` | `later` | The request ran past its `deadline_ms` and has nothing to answer with (`turn`, `calls`, `detail`, `export`, `pins.save`, and a `search` still without an answer a second later). |

A transcript that is not there is not an error. The reply says `missing: true`.

## Transports

- **Standard input and output.** `node mods/agent-threads/server/serve.js` reads request lines and writes reply lines, and exits once its input ends and every reply is written.
- **A Unix socket.** The machine's daemon (`server/daemon.js`) serves each connection the same lines. `sh mods/agent-threads/core/rpc.sh '<request>'` sends one request and prints one reply. It exits 0 when a reply was printed (an error reply too), 2 for bad usage, 5 with no Node, 6 for a Node older than 22.12, and 7 when no daemon answers. While the daemon's long-lived client is up (`server/follow.js`) the script hands the request to it and starts no Node; the reply and the exit codes are the same.
- **A WebSocket.** The same daemon, on 127.0.0.1, for a client on the same computer. It carries the same messages and adds pushes (see "The WebSocket"). `sh mods/agent-threads/core/rpc.sh --ws` prints where it is, and exits 7 when there is none.

## Not there yet

These are planned as additions. Until they land a client cannot rely on them:

- No pushes on a line: over stdio and the Unix socket, `follow` is the only way to wait. Only the WebSocket has `subscribe`.
- No WebSocket for another machine: it listens on 127.0.0.1 only.
- `hello` does not say whether the server has a WebSocket, or where.
- Of the ops that do long work, only a read and `search` answer what they have at a deadline. For `turn`, `calls`, `detail`, `export` and the others `deadline_ms` ends the request.
- Version 2's sessions and turns are still the mod's wire form.
- Before a large session is read whole, only its last 2 MiB can be paged from the end, and those turns have no real numbers yet.
- `calls` answers a script's raw output, not fields. `detail` does from revision 2.
- `detail` pages a call's output only. An input over 16,384 characters is cut, not paged, and there is no page before a `from: "end"` page.
- The ledger is paged from the newest only.
- The ledger has no pushes: a client asks again when the session's `seq` moves. A subscription follows a session's turns or a search's matches.
- The ledger lists one session. A reader that joins several sessions gives each row its session's place itself.
- A session is named by its path and agent in every request, not by an id the server gives.
- Sender rules are one list for a session. Two clients that send different rules for the same session each undo the other's marks.
