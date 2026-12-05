# The session server's protocol

The session server (`mods/agent-threads/server/`) reads agent transcripts on a machine and serves the parsed sessions. This page is the protocol it speaks, version 1, as the code has it (`server/protocol.js` for the checks and shapes, `server/index.js` for the ops). `docs/develop.md` says how the server is started and where its socket lives.

Version 1 was made for the mod. Its sessions and turns travel in the mod's own form (see "The wire form"), which follows `core/turns.js` and can change with any mod version. Another client can use the framing, the ops, the cursors and the errors on this page. It should not build on the fields inside a session or a turn yet.

## The golden file

`test/fixtures/protocol/v1.golden` holds real request lines and the reply line each one got, for every op and for every error a request alone can cause (all but `read_failed` and `internal`), first as lines and then over the WebSocket. `test/server-golden.test.js` sends the requests again and fails when a reply or a push differs, so a change to what the file covers shows as a diff of that file. The same test checks that this page has a section for every op and a row for every error code.

To change the protocol: change the code, run `bun test/make-golden.js` to write the file again, read the diff, and change this page to match. The requests are the `STEPS` and `WS_STEPS` lists in `test/make-golden.js`, read against the short made-up transcript `test/fixtures/protocol/session.jsonl`.

In the file a line starting `# ` is a note, `> ` is a request line, `< ` is its reply line and `! ` is a push that followed it. A line starting `= ` opens a WebSocket connection: the requests before the first one were sent as lines, and those after it as WebSocket messages. Three values differ by machine and are written as names: `$FILE` (the transcript's path), `$NODE` and `$PID` (in hello's reply). The server in the file has the run id `golden`, the hash `golden` and the WebSocket token `golden-token`.

## Messages

One JSON message per line, UTF-8, ended by a newline. The server writes one reply line for each request line. Over the WebSocket each message is one text message with no newline, and the server also sends pushes (see "The WebSocket"). Replies come as each finishes, not in the order asked, so match them by `id`.

A request:

```json
{ "id": "q1", "v": 1, "op": "open", "file": "/abs/session.jsonl", "harness": "claude" }
```

| Field | Value |
| --- | --- |
| `id` | A string of at most 256 UTF-8 bytes, or a finite number. The reply carries it back. |
| `v` | The protocol version, `1`. |
| `op` | One of the ops below. Three of them are for the WebSocket only. |

A reply is one of:

```json
{ "id": "q1", "v": 1, "ok": { } }
{ "id": "q1", "v": 1, "error": { "code": "bad_request", "message": "n must be an integer >= 1" } }
```

A reply's `id` is `null` when the request line was not JSON, or had no `id`, or one over 256 bytes. A push is not a reply: it has no `id` and no `ok` of a request, and is told apart by its `push` field.

No reply line is over 1,048,576 UTF-8 bytes (1 MiB), its newline included. What does not fit is paged (`turns`, `ledger`), cut in pieces (`turn`) or left for another request (`calls`).

In version 1 the server ignores a request field it does not know. A client ignores a reply field it does not know.

## Naming a session

Every op but `hello`, `unsubscribe` and `ack` names its session with these fields:

| Field | Value |
| --- | --- |
| `file` | The transcript's absolute path. It is also the key the server holds the session by. |
| `harness` | The agent that wrote it: `claude`, `codex`, `opencode`, `pi`, `cursor` or `antigravity`. |
| `db`, `oid` | For `opencode` only, and needed there: the database's path and the session's id in it. |

The server reads a session the first time it is named and keeps it in memory. It lets go of a session that no request named for 10 minutes, and of the oldest ones past four that no request named for a minute. A cursor from before that is answered as replaced (see "Cursors").

## Cursors

A cursor says how far a client has read:

```json
{ "head": "00000000-0000-4000-9000-000000000002", "offset": 5517, "seq": "golden.12" }
```

`head` names the transcript's first record (`null` when it has none yet), `offset` is the bytes read, and `seq` is the server's run id, a dot, and the session's version. The version rises each time a read changes the session. A client keeps the cursor a reply gave and sends it back whole. It never builds one.

A cursor is stale when it comes from another server run, from before the transcript was read again from the top, from another file's head, or from past the end of a file that shrank. A stale cursor is not an error: the reply says `replaced: true`, and the client drops what it holds and takes every turn again.

`turns` pages with a `next` token, a string the client sends back as it is. A token from another server run, or from before the session was read again from the top, answers the error `bad_cursor`. The client then starts the pull over with `next: null`.

## The ops

### `hello`

Says what the server is. Takes one optional field, `hash`, a string: the client's own version. The server does not use it.

Reply:

| Field | Value |
| --- | --- |
| `server` | `"agent-threads"` |
| `v` | The version it speaks, `1`. |
| `hash` | The mod version the server's files came from, or `dev` in a checkout. |
| `gen` | This run's id. It is the first part of every cursor's `seq`. |
| `node`, `pid` | The Node version and the process id. |
| `cap` | The reply limit in bytes, 1,048,576. |
| `methods` | The ops that have a version of their own, with the version: `{ "ledger": 1 }`. |
| `ops` | The ops it has. A client uses an op only when it is listed, and keeps its own way of doing the work otherwise. The WebSocket's three ops are not in the list: a server that has a WebSocket has them. |

Over the WebSocket, hello also carries `token` and must be a connection's first message (see "The WebSocket"). The reply is the same.

### `open`

Reads the session and answers its header with no turns.

| Request field | Value |
| --- | --- |
| `wait_ms` | Optional. How long to wait for the read, an integer from 0 to 25,000. 20,000 when not given. |

Reply: `session` (the header, see "The wire form"), `count` (how many turns it has), `loaded` (the read reached the end of the file), `missing` (the file is not there), `offset` and `size` (bytes read and the file's bytes, `size` null before the first read), and `cursor`.

When the read is not done within `wait_ms`, the reply is what the server has so far, with `loaded: false`. Ask again, or `follow`.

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

### `turn`

Answers one turn as text, in pieces that fit a reply.

| Request field | Value |
| --- | --- |
| `n` | The turn's number, from 1. |
| `at` | Optional. The place in the text to start from, 0 when not given. |
| `tv` | Optional. The `tv` the first piece gave, sent with every later piece. |

Reply: `n`, `json` (a piece of the turn's JSON text), `at` (where the piece starts), `of` (the whole text's length) and `tv` (the turn's version this text is of).

`at` and `of` count UTF-16 code units, as a JavaScript string's `length` does, not bytes or code points: a character outside the Basic Multilingual Plane counts 2. No piece ends inside such a pair.

Join the pieces until their lengths add up to `of`, then parse the text as one wire-form turn. Every later piece must come back with the same `tv` as the first. When it does not, the server no longer has that version's text: start the turn over from `at` 0.

An `n` past the last turn answers `bad_request`.

### `calls`

Answers the inputs and results of tool calls, as `core/calls.sh` prints them.

| Request field | Value |
| --- | --- |
| `ids` | A list of 1 to 20 call ids. |
| `tail` | Optional boolean. Read only the end of the transcript, for a call still running. |

Reply: `code` (the script's exit code), `stdout` (one JSON line per part found: `{"id","k":"in","ts","in"}` for a call and `{"id","k":"out","ts","err","out","lines"}` for its result), `stderr` (at most 2,000 characters) and `rest`.

When the output does not fit in one reply, `stdout` keeps whole lines only, and `rest` lists the ids left out. Ask for those again.

### `detail`

Answers one call in full: `calls` for a single id, with the call's whole input as one more line, `{"id","k":"whole","in","len"}`.

| Request field | Value |
| --- | --- |
| `call` | The call's id. |
| `tail` | Optional boolean, as in `calls`. |

Reply: as `calls`.

A request with no `call` takes its call id from the request's own `id`. That is kept for old clients. Send `call`.

### `follow`

Waits for the session to change: a long poll.

| Request field | Value |
| --- | --- |
| `cursor` | The client's cursor. Needed. |
| `wait_ms` | How long to wait, an integer from 0 to 25,000. Needed. |

Reply: `woke`, `cursor` (the session's cursor now), `count`, `fresh` and `replaced` (the request's cursor was stale).

| `woke` | Meaning |
| --- | --- |
| `change` | The session moved past the cursor, or the cursor was stale. Pull with `turns`. |
| `missing` | The transcript went away while waiting. |
| `new` | Other transcripts appeared in the session's folder. `fresh` lists their paths. Not for `opencode`. |
| `timeout` | Nothing happened within `wait_ms`. Ask again. |

The server reads what is on disk before it waits, so a cursor behind the file answers `change` at once. With `wait_ms` 0 the answer can be `timeout` before that read ends. Read `replaced` and compare the cursors in that case.

### `ledger`

Answers the Trajectory's rows, totals and filters for one session, made by the code the mod's own Trajectory uses (`core/ledger.js`). The rows are plain JSON with the fields listed here, not the mod's wire form. The op has a version of its own, `lv`, now 1, which hello gives in `methods`.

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

The server makes a session's rows once and keeps them until the session changes, for every client and whatever `going` says (only the newest turn's rows differ with it). It makes at most 2,000 turns' rows in one request. When that is not all of them, the reply has `partial: true`, no rows, `totals`, `listed` and `of` set to `null`, `built` and `turns` (how many turns are done, and how many there are) and a `next`. Send the request again with that `next` until `partial` is `false`. The server goes on only when asked, so a client that stops asking has cancelled the work.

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
| `total` | Milliseconds the turn took, for a turn that ended or was interrupted, else `null`. |
| `tokens` | The turn's tokens. |
| `calls`, `fails` | Its calls, and how many failed. |
| `cnt` | Its rows by lane: `steps`, `input`, `model`, `tools`, `failed`, `user` and `agent`. |
| `failKeys`, `userKeys` | The keys of its failed calls and of the user's messages. |
| `going` | The turn is running (the request said `going` and this is the newest turn). |
| `timed` | Its steps have times. When `false` every step's `start` and `dur` is `null`. |
| `interrupted` | The turn was interrupted. |
| `agent` | The prompt came from another agent, not the user. |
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
| `call` | For a call: its id, for `calls` and `detail`. |
| `out` | For a call: the first line of its result, when the reader kept one. |
| `sub` | For a subagent call: `{ "state", "tokens" }`. |
| `sender` | For a prompt from another agent: its name, else `null`. |
| `notice` | `true` for a turn that started by itself (a task notification, a goal). |
| `open` | `true` for a call with no result yet. |
| `noResult` | `true` for a subagent whose outcome was not recorded. |
| `lastAt`, `interrupted` | For a call with no result in a turn that is not running: the turn's last recorded event, and whether the turn was interrupted. |
| `reading` | `true` for a call with no end yet in a session still being read. |

The fields from `call` on are there only when they apply. A row too large for a reply comes as `{ "kind", "key", "n", "big": true }`.

## The WebSocket

The machine's daemon also listens on a WebSocket, for a client on the same computer that cannot open a Unix socket (a Herdr mod is one). It carries every op above, one JSON message per text message, and three ops of its own that push a session's changes to the client, so the client does not ask with `follow`.

**Finding it.** The daemon listens on 127.0.0.1 only, on a port the system picks, and makes a token at random for each run. It writes them to a file only its user can read, and `sh mods/agent-threads/core/rpc.sh --ws` prints that file as one line:

```json
{ "host": "127.0.0.1", "port": 49152, "token": "…", "pid": 4242, "gen": "…" }
```

**The first message** on a connection is `hello` with the token, `{ "id": "h", "v": 1, "op": "hello", "token": "…" }`. Any other first message, or another token, answers the error `bad_token`, and the server closes the connection. So does a connection that sends no good hello within 5 seconds.

**Limits.** A message from the client over 8,388,608 bytes (8 MiB) closes the connection. Replies keep the reply limit of a line, and a push is under it too.

### `subscribe`

Starts pushes for one session. A connection can hold several subscriptions.

| Request field | Value |
| --- | --- |
| `cursor` | A cursor or `null`: how far the client has read. With `null` the first push carries every turn. |
| `credits` | Optional. How many pushes the connection may have out that the client has not acknowledged, an integer from 1 to 6. 4 when not given. It is one number for the whole connection, and the last `subscribe` that gives it sets it. |

Reply: `sub` (the subscription's number, for its pushes and for `unsubscribe`) and `credits` (the connection's number now).

A push follows whenever the session is past the subscription's cursor:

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
| `replaced` | The subscription's cursor went stale. Drop what is held and pull every turn with `turns`. | `cursor` and `count`. |
| `new` | Other transcripts appeared in the session's folder. | `fresh` (their paths) and `cursor`. |
| `ended` | The transcript went away. | `cursor` and `missing: true`. |

After an `appended`, `updated` or `replaced` push the subscription's cursor is the push's `ok.cursor`. `new` and `ended` leave it where it was. When an `appended` or `updated` push has a `next` that is not `null`, its turns did not all fit: pull the rest with `turns`, sending the push's `since` and that `next`.

The server sends a push only while the connection has credit, that is while fewer than `credits` pushes are unacknowledged. What changes meanwhile is not queued one push per change: the next push, once there is credit, carries everything since the subscription's cursor.

### `ack`

Says the client has read every push up to a number, which gives the connection its credit back.

| Request field | Value |
| --- | --- |
| `upto` | A push's number, an integer from 0. Every push up to it counts as read. |

`ack` takes no `id` and has no reply, not even for a bad `upto`.

### `unsubscribe`

Ends a subscription.

| Request field | Value |
| --- | --- |
| `sub` | The subscription's number. |

Reply: `sub`. A number the connection does not hold answers the same.

A connection's subscriptions end when it closes.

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

The header is every field of the session but its turns, its calls and the reader's working state (`DROP` in `server/protocol.js`), plus `openN`, the numbers of the turns still open. A client decodes the turns first, then the header with them.

## Errors

An error reply has a `code` from this list and a `message` for a person. Switch on `code` only.

| Code | Meaning |
| --- | --- |
| `bad_json` | The line is not JSON. The reply's `id` is null. |
| `bad_request` | A field is missing, of the wrong type or out of range. The message names it. |
| `bad_version` | `v` is not a version the server speaks, or `lv` is not the server's ledger version. |
| `unknown_op` | The server has no such op. |
| `bad_cursor` | A `next` token of `turns` or `ledger` from another server run, or from before the session was read again. Start the pull over. |
| `read_failed` | The transcript's reader stopped. The message has its exit code and the start of what it said. |
| `internal` | A fault in the server. |
| `bad_token` | Over the WebSocket: the connection's first message was not hello with the server's token. The connection is closed. |

A transcript that is not there is not an error. The reply says `missing: true`.

## Transports

- **Standard input and output.** `node mods/agent-threads/server/serve.js` reads request lines and writes reply lines, and exits once its input ends and every reply is written.
- **A Unix socket.** The machine's daemon (`server/daemon.js`) serves each connection the same lines. `sh mods/agent-threads/core/rpc.sh '<request>'` sends one request and prints one reply. It exits 0 when a reply was printed (an error reply too), 2 for bad usage, 5 with no Node, 6 for a Node older than 22.12, and 7 when no daemon answers.
- **A WebSocket.** The same daemon, on 127.0.0.1, for a client on the same computer. It carries the same messages and adds pushes (see "The WebSocket"). `sh mods/agent-threads/core/rpc.sh --ws` prints where it is, and exits 7 when there is none.

## Not in version 1

These are planned as additions. Until they land a client cannot rely on them:

- No way to cancel a request or give it a deadline, other than `wait_ms`.
- No pushes on a line: over stdio and the Unix socket, `follow` is the only way to wait. Only the WebSocket has `subscribe`.
- No WebSocket for another machine: it listens on 127.0.0.1 only.
- `hello` lists op names only, with no revision or limits for each op, and does not say whether the server has a WebSocket.
- Turns are paged from the oldest only. The ledger is paged from the newest only.
- The ledger has no pushes: a client asks again when the session's `seq` moves.
- The ledger lists one session. A reader that joins several sessions gives each row its session's place itself.
- `calls` and `detail` answer a script's raw output, not fields.
- A session is named by its path and agent in every request, not by an id the server gives.
