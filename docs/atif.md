# The session export: what goes beyond ATIF

For people who build other tools that read the export. `bun core/atif.js [--no-reasoning] [--inline-helpers] <transcript> [agent]`, run in the mod's folder, writes a session as a trajectory in Harbor's Agent Trajectory Interchange Format (ATIF). Harbor defines the standard fields and leaves the `extra` objects open. This page lists what Agent Threads puts in them, how helpers are linked and what order the steps are in.

## Format version

`schema_version` is `ATIF-v1.7`.

A field with no value is left out, not written as `null`, except where a type below says "or null". An `extra` object with no fields is left out too.

## Extra fields

Each heading below is a place an `extra` object stands. The same name in two places is two fields. A dot in a name is a key inside an object, and `[]` is each item of an array.

In the "Name" column, **Harbor** marks a name that Harbor's own converters write in the same place, and **ours** marks a name that Agent Threads chose.

### File

The `extra` of the trajectory itself, a helper's trajectory included.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `title` | string | ours | The session's title. |
| `agent_name` | string | ours | The name the session gave its agent. |
| `subagents_no_call_names` | array of objects | ours | Helpers' transcripts that no call in the session names. Only some agents' sessions have it, on the outermost trajectory, with 200 items at most. |
| `subagents_no_call_names[].hint` | object | ours | What may connect the transcript to the session. These are hints, not links. |
| `subagents_no_call_names[].hint.note` | string | ours | A sentence that says how to read the hints. |
| `subagents_no_call_names[].hint.shared_prompt_id` | string or null | ours | A prompt id the transcript shares with the session. |
| `subagents_no_call_names[].hint.same_prompt_calls` | array of strings | ours | The ids of calls with no launch record whose prompt is this transcript's first prompt. |
| `subagents_no_call_names[].trajectory` | object | ours | The helper's whole trajectory. Not written with `--inline-helpers`. |
| `subagents_no_call_names[].trajectory_id` | string | ours | With `--inline-helpers` only, in place of `trajectory`: the helper's id, which its steps carry as `agent_id`. |

### Agent

`agent.extra`.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `reader` | string | ours | Always `agent-threads`: what read the transcript. |

### Step

`steps[].extra`. A turn is one prompt and the work that answers it.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `turn` | integer | ours | The turn's number in its own session, from 1. |
| `turn_id` | string | ours | The turn's id, which stays the same from one export to the next. |
| `agent_id` | string | Harbor | The helper whose step this is. Some agents' sessions have it on every helper step; with `--inline-helpers`, every session does. |
| `is_sidechain` | boolean | Harbor | `true` on a helper's step, `false` on the main session's. Some agents' sessions have it on every step. In the others, only the helper steps that `--inline-helpers` moves have it. |
| `sender` | object | ours | On a user step, who sent the prompt when it was not the person. |
| `sender.kind` | string | ours | For example `peer` (another agent), `hc` (a tagged report or request from another agent), `scheduled`, `sdk`, `goal` or `task-notification`. |
| `sender.name` | string | ours | The sender's name, when the message gives one. |
| `sender.request` | boolean | ours | `true` on an `hc` message that asks for an answer. |
| `images` | integer | ours | On a user step, how many images the prompt had. The images are not in the file. |
| `kind` | string | ours | `background_update`: work done in the background after the turn's reply. |
| `reasoning_withheld` | integer | ours | How many blocks of model reasoning are not in the file (only a signature, redacted or encrypted, or cut with a step past the step limit). |
| `end_ts` | string | ours | On the step with the turn's reply, when the turn ended (ISO 8601). |
| `cut` | integer | ours | The step's `message` was cut. The value is the limit, in characters, that it was cut at. |
| `calls_not_listed` | integer | ours | Calls that were counted but not named. The command line names every call, so only a trajectory built from the pane's reader has this. |
| `duration_ms` | integer | ours | The turn's working time in milliseconds, on its last agent step. |
| `done` | boolean | ours | `false` when the turn had not ended. A finished turn does not have the field. |
| `interrupted` | boolean | ours | `true` when the turn was stopped. |
| `errors` | array of strings | ours | The errors the turn met, at most 20. |
| `compactions` | integer | ours | How many times the context was compacted in the turn. |
| `answered_in` | integer | ours | This turn was cut off before it replied, for example by a usage limit, and the turn with this `turn` number replied later. |
| `answered_by` | integer | ours | This turn had no reply of its own: it was answered together with the turn that has this `turn` number. |

The fields from `duration_ms` down are about the whole turn and stand on its last agent step. A turn with no agent step has only `done` and `interrupted`, on its user step.

### Step metrics

`steps[].metrics.extra`. Token counts are kept per turn, so `metrics` stands on the turn's last agent step.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `cache_creation_input_tokens` | integer | Harbor | Tokens written to the cache. They are also part of `prompt_tokens`. |
| `scope` | string | ours | `turn`: the counts are the sum for the whole turn. |
| `model_messages` | integer | ours | How many model messages the sum is made of. |

### Tool call

`steps[].tool_calls[].extra`.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `input` | string | ours | A summary of the call's input, at most 120 characters. The whole input is in the standard `arguments`. |
| `arguments_unread` | string | ours | Why `arguments` is `{}`: `not JSON` or `not read`. |
| `id_from_reader` | boolean | ours | `true` when the transcript gives the call no id, so `tool_call_id` was made up as `<turn id>#<step>.<call>`. |
| `started` | string | ours | When the call was made (ISO 8601). |
| `raw_arguments` | any JSON value | Harbor | The input as the transcript has it. Only some agents' calls have it. |

### Result

`steps[].observation.results[].extra`.

| Field | Type | Name | Meaning |
|---|---|---|---|
| `result_ts` | string | ours | When the result was written (ISO 8601). |
| `tool_result_is_error` | boolean | Harbor | Whether the call failed. Left out when that is not known. |
| `no_result` | boolean | ours | `true` when no result is recorded for the call, usually because it has none yet. A call with no time of its own can have `content` all the same, so do not drop the text because of this field. |
| `subagent` | object | ours | The helper's run, on the call that started it. |
| `subagent.agent` | string | ours | The helper's id. |
| `subagent.state` | string | ours | The run's state as last recorded, for example `running` or `completed`. |
| `subagent.tokens` | integer | ours | The tokens the run used. |
| `subagent.ms` | integer | ours | The run's time in milliseconds. |
| `subagent.bg` | boolean | ours | `true` when the helper was started in the background and no time for it is recorded. |
| `subagent_transcript` | string | ours | `not found`: the helper's steps are not in the file, because its transcript was not found, was not accepted or holds no turn, or the helper is below the fourth level. |
| `subagent_reason` | string | ours | With `subagent_transcript`, why a transcript that was found was not accepted. The text is for a person to read. |
| `subagent_link` | string | ours | The helper is linked on weaker evidence than usual. The text starts with `id only:` and says why, for a person to read. |

## How helpers are linked

A helper is an agent that a call started. Its steps come from its own transcript. The export reads helpers' transcripts for some agents only, so other sessions have no helper steps.

**Nested, the default.** Each helper is a whole trajectory in the `subagent_trajectories` array of the trajectory that started it. The result of the call that started it has a standard `subagent_trajectory_ref`, with the helper's `trajectory_id` and the session's `session_id`. A helper's own helpers are nested in it the same way, down to four levels. A helper's `session_id` is the outermost session's, and its `step_id` starts at 1. A trajectory's token totals in `final_metrics` add its nested helpers' totals to its own tokens only when it and every helper directly in it have that total. If one helper lacks it, the total holds the trajectory's own tokens only, without any helper's; if the trajectory itself has none, the total is left out. This is decided for each of the three token totals by itself, at each level, so an outermost total can count a helper and still miss the tokens of that helper's own helpers. Transcripts that no call names are apart, in `extra.subagents_no_call_names`, and are not counted.

**With `--inline-helpers`.** Every helper's steps are in the one `steps` list, those of transcripts that no call names included. There is no `subagent_trajectories` and no `subagent_trajectory_ref`. Each helper step has `extra.agent_id` and `extra.is_sidechain: true`. `final_metrics` are the sums over that list. The rest of a helper's trajectory, such as its `agent` and `extra`, is not kept. A session with no helpers is written the same as without the option.

## Step order

`step_id` counts from 1 in the order of `steps`.

**Nested.** Each trajectory's steps are in its session's order: turn by turn, the user step first, then the agent's steps, then any background updates. The order does not come from `timestamp`, which is left out where the transcript gives no time.

**With `--inline-helpers`.** The steps of all sessions are merged by the time each is placed by, and each session's own steps keep the order above. A step is placed by its own `timestamp`, unless it has none or the step before it in its session is placed by a later time: then it is placed by that later time. A helper's step is also never placed by an earlier time than the one that places the step holding the call that started the helper. The call's own time, in `tool_calls[].extra.started`, does not count, even when it is later. A step with no time to be placed by comes first. Of steps placed by the same time, a session's come before its helpers', and those of transcripts that no call names come last. `timestamp` itself is not changed.
