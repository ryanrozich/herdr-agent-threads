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

No reply line is over 1,048,576 UTF-8 bytes (1 MiB), its newline included. What does not fit is paged (`turns`), cut in pieces (`turn`) or left for another request (`calls`).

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
| `methods` | The ops that have a version of their own, with the version: `{ "search": 1 }`. |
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

#### From the newest turn

Four more optional fields page a session from its end. A request without them is answered as above.

| Request field | Value |
| --- | --- |
| `from` | `"end"`: the page is the newest turns. It does not go with `since`. |
| `limit` | With `from: "end"`: how many turns at most, an integer from 1 to 500, 50 when not given. |
| `summary` | `true`: each turn comes as a summary. It works from either end. |
| `after` | With `from: "end"` and no `next`: the `tail.size` of the tail page the client has (see below). |

The reply has `from: "end"` too. A server from before these fields ignores them and answers from the top, without `from`, so a client can tell which it got.

The turns are the newest `limit`, oldest first, fewer when they would pass the reply's limit in bytes. `next` is a token for the page before them, `null` when the page starts at turn 1. Send it back with `from: "end"`.

`rest` is what the page leaves out, the turns before it: `count`, `size` (about the characters of those turns' JSON), and `first` and `last`, the first and last of their times in milliseconds, each `null` when no turn has one.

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
| `sv` | Optional. The search version the client speaks. Any other than the server's is refused with `bad_version`. |
| `wait_ms` | Optional, as in `open`. |

| Reply field | Value |
| --- | --- |
| `sv`, `q` | The search version, and the words as sent. |
| `matches` | A list of `{ n, in }`: the turn's number, and where the words are (`turn`, `answer` or `question`). |
| `count` | How many matches this page holds. |
| `from` | How many of the session's oldest turns the search left out. 0 for a search of the whole session. With `since`, keep the earlier matches up to turn `from` and take the reply's for the rest. |
| `scanned` | The last turn looked at. |
| `turns` | How many turns the session has. |
| `next` | The `after` of the next page, or `null` at the end. |
| `cursor` | The session's cursor when the page's scan started. |
| `changed` | The session moved on under the scan. Search again with `since` set to `cursor`. |
| `loaded`, `missing` | As in `open`. A result with `loaded` false is not of the whole session. |

A search with a higher `seq` on the same `stream` ends every older one still running there. The older one answers `cancelled`, and so does a request that arrives with a `seq` under the stream's newest. A `since` from another server run, or from before the session was read again, gets a search of the whole session (`from` 0).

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
| `bad_version` | `v` is not a version the server speaks. |
| `unknown_op` | The server has no such op. |
| `bad_cursor` | A `next` token from another server run, or from before the session was read again. Start the pull over. |
| `read_failed` | The transcript's reader stopped. The message has its exit code and the start of what it said. |
| `internal` | A fault in the server. |
| `cancelled` | A `search` that a newer search on the same `stream` took the place of. |
| `bad_token` | Over the WebSocket: the connection's first message was not hello with the server's token. The connection is closed. |

A transcript that is not there is not an error. The reply says `missing: true`.

## Transports

- **Standard input and output.** `node mods/agent-threads/server/serve.js` reads request lines and writes reply lines, and exits once its input ends and every reply is written.
- **A Unix socket.** The machine's daemon (`server/daemon.js`) serves each connection the same lines. `sh mods/agent-threads/core/rpc.sh '<request>'` sends one request and prints one reply. It exits 0 when a reply was printed (an error reply too), 2 for bad usage, 5 with no Node, 6 for a Node older than 22.12, and 7 when no daemon answers.
- **A WebSocket.** The same daemon, on 127.0.0.1, for a client on the same computer. It carries the same messages and adds pushes (see "The WebSocket"). `sh mods/agent-threads/core/rpc.sh --ws` prints where it is, and exits 7 when there is none.

## Not in version 1

These are planned as additions. Until they land a client cannot rely on them:

- No way to cancel a request or give it a deadline, other than `wait_ms` and a newer `search` on the same stream.
- No pushes on a line: over stdio and the Unix socket, `follow` is the only way to wait. Only the WebSocket has `subscribe`.
- No WebSocket for another machine: it listens on 127.0.0.1 only.
- `hello` lists op names only, with no revision or limits for each op, and does not say whether the server has a WebSocket.
- Before a large session is read whole, only its last 2 MiB can be paged from the end, and those turns have no real numbers yet.
- `calls` and `detail` answer a script's raw output, not fields.
- A session is named by its path and agent in every request, not by an id the server gives.
