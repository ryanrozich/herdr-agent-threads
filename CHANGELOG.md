# Changelog

## [1.4.0](https://github.com/ryanrozich/herdr-agent-threads/compare/v1.3.0...v1.4.0) (2026-12-05)


### Features

* **remote:** a machine gets the reader's scripts once, and the pane says when it lacks jq or is out of reach ([#387](https://github.com/ryanrozich/herdr-agent-threads/issues/387)) ([bde0a51](https://github.com/ryanrozich/herdr-agent-threads/commit/bde0a5120aad58e79fe2af3f79541449957ac54c))
* **remote:** a machine with node needs no jq to show its sessions ([#422](https://github.com/ryanrozich/herdr-agent-threads/issues/422)) ([800e525](https://github.com/ryanrozich/herdr-agent-threads/commit/800e525b4fd766461bc3977ffd037c6d9a814fab))
* **remote:** a pane on another machine's terminal finds its session there ([#386](https://github.com/ryanrozich/herdr-agent-threads/issues/386)) ([1f4434a](https://github.com/ryanrozich/herdr-agent-threads/commit/1f4434adb363a7aa0343dd97174929ffa7fcd2a7))
* **remote:** a session on another machine is read there and followed there ([#390](https://github.com/ryanrozich/herdr-agent-threads/issues/390)) ([b3bb1e9](https://github.com/ryanrozich/herdr-agent-threads/commit/b3bb1e97986f506160939c49fb15f6dc55ff971b))
* **remote:** pins, calls and the shared session are kept by machine, and a remote image says it is not shown yet ([#391](https://github.com/ryanrozich/herdr-agent-threads/issues/391)) ([9eaf4b1](https://github.com/ryanrozich/herdr-agent-threads/commit/9eaf4b10369ee76264b27ef3a4e7a2e09aa69a29))
* **server:** a server on each machine reads sessions for the panes, and remote panes follow through it ([#410](https://github.com/ryanrozich/herdr-agent-threads/issues/410)) ([84ae06d](https://github.com/ryanrozich/herdr-agent-threads/commit/84ae06de36170445534d788b4a0ba2854776daa1))
* **server:** this computer's sessions can be read through the server over a WebSocket, with pushed updates ([#419](https://github.com/ryanrozich/herdr-agent-threads/issues/419)) ([37bf772](https://github.com/ryanrozich/herdr-agent-threads/commit/37bf77248eab5aedf18d394a45889ff44cab56d0))
* **threads:** a chart of tokens over the session's time while it loads ([#331](https://github.com/ryanrozich/herdr-agent-threads/issues/331)) ([556dcc9](https://github.com/ryanrozich/herdr-agent-threads/commit/556dcc980698441488cb06e6b509f81c9081de88))
* **threads:** Agent Threads actions in Herdr's command palette ([#424](https://github.com/ryanrozich/herdr-agent-threads/issues/424)) ([02615a1](https://github.com/ryanrozich/herdr-agent-threads/commit/02615a1ae9fc0884905797403291b699a9f263e8))
* **threads:** each pane names itself in Herdr's header, and the rows that only repeated the name go ([#349](https://github.com/ryanrozich/herdr-agent-threads/issues/349)) ([8290342](https://github.com/ryanrozich/herdr-agent-threads/commit/829034244b1562ad29e8ef99c5c6cbe402fc240f))
* **threads:** panes in one window that show one session share one parsed copy of it ([#336](https://github.com/ryanrozich/herdr-agent-threads/issues/336)) ([271cea5](https://github.com/ryanrozich/herdr-agent-threads/commit/271cea5be013518a7ff06a258f37e7eda9e34048))
* **trajectory:** a call's detail shows its whole input and its result ([#356](https://github.com/ryanrozich/herdr-agent-threads/issues/356)) ([40e789c](https://github.com/ryanrozich/herdr-agent-threads/commit/40e789cbd9f44057703fe96c0dd30e1b6e4bd9d3))
* **trajectory:** a call's row shows its input, an arrow and the start of its result ([#397](https://github.com/ryanrozich/herdr-agent-threads/issues/397)) ([768d853](https://github.com/ryanrozich/herdr-agent-threads/commit/768d853c195f0bc9399627368659dd880ef962d2))
* **trajectory:** a shell row leaves out its cd and names the folder ([#351](https://github.com/ryanrozich/herdr-agent-threads/issues/351)) ([2b8be80](https://github.com/ryanrozich/herdr-agent-threads/commit/2b8be80e59201190d0e7e3484a03a83705ea5167))
* **trajectory:** the timeline across the Trajectory (slice 1) ([#299](https://github.com/ryanrozich/herdr-agent-threads/issues/299)) ([9040628](https://github.com/ryanrozich/herdr-agent-threads/commit/904062841397f9cdba219b8dc1448fc00bdd4da4))


### Bug Fixes

* a click on a closed pin or turn opens it when the pointer moves on after the release ([#324](https://github.com/ryanrozich/herdr-agent-threads/issues/324)) ([71092c7](https://github.com/ryanrozich/herdr-agent-threads/commit/71092c7f194773ee3a05b9fabc8ae2de0d601512))
* end a rows build's slice on time in turns with hundreds of steps ([#330](https://github.com/ryanrozich/herdr-agent-threads/issues/330)) ([0d91e16](https://github.com/ryanrozich/herdr-agent-threads/commit/0d91e1675a709e10a8561ffe4f578bd9327f217b))
* show a wide table in an open reply whole, not cut on both sides ([#325](https://github.com/ryanrozich/herdr-agent-threads/issues/325)) ([fa6b294](https://github.com/ryanrozich/herdr-agent-threads/commit/fa6b294277a2ecd4d73b7bda4813127d881ca9e6))
* **tests:** the leftover check and the test cleanup read no process's environment ([#317](https://github.com/ryanrozich/herdr-agent-threads/issues/317)) ([60bf9e5](https://github.com/ryanrozich/herdr-agent-threads/commit/60bf9e5a77237149c8d96d064e0e7a84717713a5))
* **tests:** the still script's cleanup reads no process's environment ([#320](https://github.com/ryanrozich/herdr-agent-threads/issues/320)) ([8733674](https://github.com/ryanrozich/herdr-agent-threads/commit/8733674fb22fc4d1adb0bd67f6ed98a500d330a2))
* **threads:** a drag on a Threads pane's edge moves that edge on every Herdr from 0.1.16 up, new releases too ([#454](https://github.com/ryanrozich/herdr-agent-threads/issues/454)) ([822af52](https://github.com/ryanrozich/herdr-agent-threads/commit/822af5211fea23b2161036487506db366cbc445a))
* **threads:** a search on a long session counts its matches across draws ([#427](https://github.com/ryanrozich/herdr-agent-threads/issues/427)) ([9f6b1e8](https://github.com/ryanrozich/herdr-agent-threads/commit/9f6b1e8f1c673447e354f53bfe8db1d9432a8c7a))
* **threads:** a session past 10,000 rows keeps its Chat list, as a window of rows ([#291](https://github.com/ryanrozich/herdr-agent-threads/issues/291)) ([60f2bf8](https://github.com/ryanrozich/herdr-agent-threads/commit/60f2bf85d39e722b3021f8bc1a4d6b8f684cc169))
* **threads:** a task or timer that resumes after its pane closed does nothing ([#470](https://github.com/ryanrozich/herdr-agent-threads/issues/470)) ([1a59449](https://github.com/ryanrozich/herdr-agent-threads/commit/1a5944917c41557d67d4c25f5899a399729bbe89))
* **threads:** a toast stands off the list and the terminal in any theme ([#499](https://github.com/ryanrozich/herdr-agent-threads/issues/499)) ([bff5455](https://github.com/ryanrozich/herdr-agent-threads/commit/bff54557df227d67fb1c7e5e3551066c264ec093))
* **threads:** a turn keeps its answer as the reply when more work follows ([#322](https://github.com/ryanrozich/herdr-agent-threads/issues/322)) ([ec80ae1](https://github.com/ryanrozich/herdr-agent-threads/commit/ec80ae1e026c816d2e7639fb2a441bffff75713b))
* **threads:** a window's Threads panes share one memory budget, so a very large session no longer fills the VM ([#329](https://github.com/ryanrozich/herdr-agent-threads/issues/329)) ([a2b70d7](https://github.com/ryanrozich/herdr-agent-threads/commit/a2b70d7d727ec7a387a813e9e40abf66d356a343))
* **threads:** each pane keeps its own shapes of a shared session's turns, and the Pinned pane shapes only its pins ([#339](https://github.com/ryanrozich/herdr-agent-threads/issues/339)) ([57f12e2](https://github.com/ryanrozich/herdr-agent-threads/commit/57f12e2b6b71cbe9466e3124c1ed59dd4242d0cc))
* **threads:** every pane's loading card has the session's last write, newest prompt and start ([#362](https://github.com/ryanrozich/herdr-agent-threads/issues/362)) ([9d02b61](https://github.com/ryanrozich/herdr-agent-threads/commit/9d02b61a26e94aad740d4d6b822d1f061da404cf))
* **threads:** hold the settings card inside its pane when the measured height is too large ([#346](https://github.com/ryanrozich/herdr-agent-threads/issues/346)) ([b2bcfe5](https://github.com/ryanrozich/herdr-agent-threads/commit/b2bcfe5d57d399da14c05757134f77d5fb7f6300))
* **threads:** no size goes to a pane that was moved out of its row ([#495](https://github.com/ryanrozich/herdr-agent-threads/issues/495)) ([eb45d41](https://github.com/ryanrozich/herdr-agent-threads/commit/eb45d419e00b87be60a6e9113bc10f74c30132ff))
* **threads:** on Herdr 0.1.19 a drag on a Threads pane's edge moves that edge ([#421](https://github.com/ryanrozich/herdr-agent-threads/issues/421)) ([2b8f511](https://github.com/ryanrozich/herdr-agent-threads/commit/2b8f511068469013f7af915408cda75272c553e2))
* **threads:** on Herdr 0.1.20 a drag on a Threads pane's edge moves that edge ([#428](https://github.com/ryanrozich/herdr-agent-threads/issues/428)) ([c3bf5cd](https://github.com/ryanrozich/herdr-agent-threads/commit/c3bf5cdc2c2e03a838847d878ac42b0227e75750))
* **threads:** the Chat and the Trajectory read where Herdr has them scrolled ([#420](https://github.com/ryanrozich/herdr-agent-threads/issues/420)) ([82a78c4](https://github.com/ryanrozich/herdr-agent-threads/commit/82a78c4208b9696db495e177a5f36a89dbc3217e))
* **threads:** the Chat stays at its end as the agent writes ([#403](https://github.com/ryanrozich/herdr-agent-threads/issues/403)) ([7523a01](https://github.com/ryanrozich/herdr-agent-threads/commit/7523a018cc62ee6bd6611b38f2dd9dc7c948c3e7))
* **threads:** the leftovers of panes sharing one session ([#359](https://github.com/ryanrozich/herdr-agent-threads/issues/359)) ([e4dedb4](https://github.com/ryanrozich/herdr-agent-threads/commit/e4dedb442d8576093e4eaa2ff87562256bcb9e9e))
* **threads:** the pane keys and splits send no px to panes one under the other ([#394](https://github.com/ryanrozich/herdr-agent-threads/issues/394)) ([b76594b](https://github.com/ryanrozich/herdr-agent-threads/commit/b76594be59d33b9f0a4f35048c52fa10787905a9))
* **threads:** the poll sends no px to panes that are one under the other ([#370](https://github.com/ryanrozich/herdr-agent-threads/issues/370)) ([25e6026](https://github.com/ryanrozich/herdr-agent-threads/commit/25e60264210444d7bba114b906a9bd0aefc7896e))
* **threads:** up and down stop at every search match, an agent message's too ([#500](https://github.com/ryanrozich/herdr-agent-threads/issues/500)) ([d92ddca](https://github.com/ryanrozich/herdr-agent-threads/commit/d92ddca10a9d6a6044e54e792bc515006bfeeede))
* **trajectory:** a call's detail keeps its lines and scrolls sideways ([#396](https://github.com/ryanrozich/herdr-agent-threads/issues/396)) ([32c02b4](https://github.com/ryanrozich/herdr-agent-threads/commit/32c02b4315b45b98f533e73125970a1dc113b73d))
* **trajectory:** the list follows new turns at its end and stays put when scrolled up ([#381](https://github.com/ryanrozich/herdr-agent-threads/issues/381)) ([25c6ab7](https://github.com/ryanrozich/herdr-agent-threads/commit/25c6ab7cd2094087f6962215ffa61b76399c611e))
* **trajectory:** the list keeps the newest turn and the reader's row when a build, a read or a trim moves it ([#366](https://github.com/ryanrozich/herdr-agent-threads/issues/366)) ([1e99bca](https://github.com/ryanrozich/herdr-agent-threads/commit/1e99bca2c0a166ada64cc0e451c74be8a2573b9d))
* **trajectory:** y and v send the split again once one that made no pane is past its time ([#429](https://github.com/ryanrozich/herdr-agent-threads/issues/429)) ([f5edd59](https://github.com/ryanrozich/herdr-agent-threads/commit/f5edd59acbc0fba25957851013b5e6e9fba7c30b))


### Performance Improvements

* **threads:** the panes and the server link rest while the window is hidden ([#425](https://github.com/ryanrozich/herdr-agent-threads/issues/425)) ([4ebcc6c](https://github.com/ryanrozich/herdr-agent-threads/commit/4ebcc6cf467ff853179baef85381b0a13dffa2df))
* **threads:** with the Beta server switch on, a write to a followed session is read once, not twice ([#455](https://github.com/ryanrozich/herdr-agent-threads/issues/455)) ([f83b14a](https://github.com/ryanrozich/herdr-agent-threads/commit/f83b14a2523d6e8ba908ea41423a716ca09247b7))

## [1.3.0](https://github.com/ryanrozich/herdr-agent-threads/compare/v1.2.0...v1.3.0) (2026-11-25)


### Features

* **timeline:** the timeline's model (part 1), with nothing drawn ([#293](https://github.com/ryanrozich/herdr-agent-threads/issues/293)) ([7029779](https://github.com/ryanrozich/herdr-agent-threads/commit/7029779a468f0d20681479bef3274607741d9ff9))


### Bug Fixes

* **threads:** a stopped draw no longer loses or mis-sizes a row ([#307](https://github.com/ryanrozich/herdr-agent-threads/issues/307)) ([fb83c97](https://github.com/ryanrozich/herdr-agent-threads/commit/fb83c97a0baa8397fb68a26870f69e21e48c99ba))
* **threads:** a stopped render no longer leaves calls, editors, images or a next draw undone ([#311](https://github.com/ryanrozich/herdr-agent-threads/issues/311)) ([3777d7d](https://github.com/ryanrozich/herdr-agent-threads/commit/3777d7d04b49dce4c9db3f43ea552f1db5eba96d))

## [1.2.0](https://github.com/ryanrozich/herdr-agent-threads/compare/v1.1.0...v1.2.0) (2026-11-24)


### Features

* **atif:** TRD-40 — keep the model's thinking in the export and run Harbor's own Claude and Codex cases against it ([#222](https://github.com/ryanrozich/herdr-agent-threads/issues/222)) ([87cdcf2](https://github.com/ryanrozich/herdr-agent-threads/commit/87cdcf206d7be8c1c6fd5a2b963c749fe4a0bdce))
* **atif:** TRD-41 — failed calls, helper steps and raw inputs use Harbor's field names ([#232](https://github.com/ryanrozich/herdr-agent-threads/issues/232)) ([5f30763](https://github.com/ryanrozich/herdr-agent-threads/commit/5f3076306e565be55a1c8b07742a172c055c040f))
* **search:** step through matches newest first with n and Shift n (TRD-37) ([#221](https://github.com/ryanrozich/herdr-agent-threads/issues/221)) ([715bd53](https://github.com/ryanrozich/herdr-agent-threads/commit/715bd53e19038efee94ff97d0df0fbaf82da7d5f))
* **senders:** a Sender rules page, the mark on a matched message, and a refused Keep that keeps what was typed ([#135](https://github.com/ryanrozich/herdr-agent-threads/issues/135)) ([24e0ddf](https://github.com/ryanrozich/herdr-agent-threads/commit/24e0ddf4abb60b56e5842c177042855e06544db4))
* **senders:** the rule editor says how many typed prompts the rule matches ([#245](https://github.com/ryanrozich/herdr-agent-threads/issues/245)) ([032356f](https://github.com/ryanrozich/herdr-agent-threads/commit/032356f6a5cd9e9357ceeddf465eda1871b1fdfc))
* **senders:** the templates stay under the rules while a rule can be added ([#249](https://github.com/ryanrozich/herdr-agent-threads/issues/249)) ([27ac6b3](https://github.com/ryanrozich/herdr-agent-threads/commit/27ac6b39501bf796efa277a4c1ed49a05fefe429))
* **settings:** Tab reaches every control on the settings card ([#124](https://github.com/ryanrozich/herdr-agent-threads/issues/124)) ([62b2e25](https://github.com/ryanrozich/herdr-agent-threads/commit/62b2e25b0b1ca233bab8c35e9a17e3fc889470bd))
* **threads:** a resize re-wraps only when the column steps, and waits 1.2 s for the pane to be still ([#258](https://github.com/ryanrozich/herdr-agent-threads/issues/258)) ([3044ad1](https://github.com/ryanrozich/herdr-agent-threads/commit/3044ad143783030643a5936be7753de82cbd9813))
* **threads:** agent messages are off the rail by default, and up and down follow the rail ([#247](https://github.com/ryanrozich/herdr-agent-threads/issues/247)) ([caa782e](https://github.com/ryanrozich/herdr-agent-threads/commit/caa782efda976c6c15bcdfa0a7cb3244545dad9b))
* **threads:** open a session at its end, still, with a loading state while it reads ([#264](https://github.com/ryanrozich/herdr-agent-threads/issues/264)) ([9c07d8b](https://github.com/ryanrozich/herdr-agent-threads/commit/9c07d8b3a2798732cd83e6703ee2ea3461c047d7))
* **threads:** unpin from the Pinned list in one click, and keep seven pins ([#281](https://github.com/ryanrozich/herdr-agent-threads/issues/281)) ([c3d589f](https://github.com/ryanrozich/herdr-agent-threads/commit/c3d589f0f3541dffcaa58c0657ba55d3a05ce772))
* **trajectory:** TRD-22 the Trajectory ledger in its own pane beside the Chat ([#233](https://github.com/ryanrozich/herdr-agent-threads/issues/233)) ([f7a7a39](https://github.com/ryanrozich/herdr-agent-threads/commit/f7a7a39d29008892c0c13d234068f0c5a6d79e95))
* **trajectory:** TRD-24 a Trajectory pane knows its dock (part 1 of 4, no visible change) ([#277](https://github.com/ryanrozich/herdr-agent-threads/issues/277)) ([d1ce235](https://github.com/ryanrozich/herdr-agent-threads/commit/d1ce23542990ace3fd30244ec933ef9ea3f67283))
* **trajectory:** TRD-24 the bottom dock's layout (part 2 of 4, no move yet) ([#278](https://github.com/ryanrozich/herdr-agent-threads/issues/278)) ([0e21299](https://github.com/ryanrozich/herdr-agent-threads/commit/0e21299a689b9f52aa70f3360180d2e8c3538d51))


### Bug Fixes

* **atif:** Antigravity results say when a call failed and ended (TRD-97 part two) ([#275](https://github.com/ryanrozich/herdr-agent-threads/issues/275)) ([635967f](https://github.com/ryanrozich/herdr-agent-threads/commit/635967fe23ea716674d6d95174d34ac057ce4149))
* **atif:** OpenCode results say whether the call failed and when it ended ([#266](https://github.com/ryanrozich/herdr-agent-threads/issues/266)) ([c76ce2e](https://github.com/ryanrozich/herdr-agent-threads/commit/c76ce2ee3275cc559640e98ca1f6fedc13469533))
* **atif:** Pi results say whether the call failed and when it ended (TRD-97 part one) ([#274](https://github.com/ryanrozich/herdr-agent-threads/issues/274)) ([215f3bf](https://github.com/ryanrozich/herdr-agent-threads/commit/215f3bfc2f5518b1d4f3497fac900e8b98b8b2f0))
* **atif:** TRD-51 — a Codex subagent rollout read alone starts at its own history ([#225](https://github.com/ryanrozich/herdr-agent-threads/issues/225)) ([b47a13b](https://github.com/ryanrozich/herdr-agent-threads/commit/b47a13b47a06057141742754adabbf80573aa9ee))
* open turns break a long hyphenated token after a "-", not inside a word ([#122](https://github.com/ryanrozich/herdr-agent-threads/issues/122)) ([2b5d4d0](https://github.com/ryanrozich/herdr-agent-threads/commit/2b5d4d031e84e838348f2315f8a5bf83e0ba2f8c))
* **rules:** the Pattern and Finds hints wrap inside the card ([#250](https://github.com/ryanrozich/herdr-agent-threads/issues/250)) ([50b32b5](https://github.com/ryanrozich/herdr-agent-threads/commit/50b32b5ab47a77fe3d2abce2f53166ffa923c550))
* **threads:** a press in a sender rule's field takes the ring, and closes the type picker ([#273](https://github.com/ryanrozich/herdr-agent-threads/issues/273)) ([efd7236](https://github.com/ryanrozich/herdr-agent-threads/commit/efd723600d867f79accf728b7ba7911169a7d589))
* **threads:** the Chat, the Trajectory and the Pinned column size and drag by weights on Herdr 0.1.18 ([#301](https://github.com/ryanrozich/herdr-agent-threads/issues/301)) ([48e7d63](https://github.com/ryanrozich/herdr-agent-threads/commit/48e7d6332bdfc36faefbb8069ed94c78f9e809a5))
* **threads:** the Threads pane drags by the edge you grab ([#244](https://github.com/ryanrozich/herdr-agent-threads/issues/244)) ([46d54fd](https://github.com/ryanrozich/herdr-agent-threads/commit/46d54fd5846145cd015c2527c0b34f5fb8a7fcb0))
* **threads:** TRD-75 a compact Trajectory below 200 px ([#262](https://github.com/ryanrozich/herdr-agent-threads/issues/262)) ([72992c2](https://github.com/ryanrozich/herdr-agent-threads/commit/72992c2078519053fe08319f1b30a52d95f01e1a))
* **threads:** TRD-75 the Chat and its Pinned column drag as a pair on weights ([#260](https://github.com/ryanrozich/herdr-agent-threads/issues/260)) ([81a4e6b](https://github.com/ryanrozich/herdr-agent-threads/commit/81a4e6b0f9bf9229cb6faad675dad155a4d5f42b))
* **threads:** TRD-75 the Chat, the Trajectory and the Pinned column on weights together ([#261](https://github.com/ryanrozich/herdr-agent-threads/issues/261)) ([3ffa634](https://github.com/ryanrozich/herdr-agent-threads/commit/3ffa6340a308d81c7a01a2061d01a75a03f900ee))
* **turns:** show the replies the agent writes after background-task notices ([#255](https://github.com/ryanrozich/herdr-agent-threads/issues/255)) ([79c9864](https://github.com/ryanrozich/herdr-agent-threads/commit/79c9864fb195ad3e467a3dc0a7041ed73995a68f))


### Performance Improvements

* **threads:** read a large session in growing calls, and keep shaping to the draw's time ([#280](https://github.com/ryanrozich/herdr-agent-threads/issues/280)) ([10f6362](https://github.com/ryanrozich/herdr-agent-threads/commit/10f6362ff196d987807112efb74638cb248f7885))

## [1.1.0](https://github.com/ryanrozich/herdr-agent-threads/compare/v1.0.0...v1.1.0) (2026-11-19)


### Features

* a line the reader left out shows as one dim note in the list ([#176](https://github.com/ryanrozich/herdr-agent-threads/issues/176)) ([90bb9f4](https://github.com/ryanrozich/herdr-agent-threads/commit/90bb9f423e2174fbcde326a395d23208e62c45ab))
* a status line with the chat's stats at the pane's foot ([#166](https://github.com/ryanrozich/herdr-agent-threads/issues/166)) ([af11856](https://github.com/ryanrozich/herdr-agent-threads/commit/af1185690fccf77b6b1067565af3e46714c87440))
* **atif:** core/atif.js writes a session as an ATIF-v1.7 trajectory ([#85](https://github.com/ryanrozich/herdr-agent-threads/issues/85)) ([def6415](https://github.com/ryanrozich/herdr-agent-threads/commit/def6415db1a802e94ab2921e1fae7df04ed12204))
* **atif:** the ATIF export nests subagents and writes whole tool arguments ([#86](https://github.com/ryanrozich/herdr-agent-threads/issues/86)) ([0865497](https://github.com/ryanrozich/herdr-agent-threads/commit/08654975a6d23ad79cfdf38853d7af40cdfcfe1a))
* **rules:** a refused Keep rule says why in the open rule too ([#121](https://github.com/ryanrozich/herdr-agent-threads/issues/121)) ([0ab7b13](https://github.com/ryanrozich/herdr-agent-threads/commit/0ab7b1387f687e29063444f1a5667262184ebbcb))
* **session:** times on steps and a record for each tool call ([#84](https://github.com/ryanrozich/herdr-agent-threads/issues/84)) ([4d58713](https://github.com/ryanrozich/herdr-agent-threads/commit/4d58713f907ec37319e69fe7b88042a08d90ad4f))
* **status-line:** a context ring for Codex, from the window its transcript states ([#175](https://github.com/ryanrozich/herdr-agent-threads/issues/175)) ([3531363](https://github.com/ryanrozich/herdr-agent-threads/commit/353136385f45fd68e7f9ad503292e3376581e8eb))
* the settings card shows the version you are running ([#154](https://github.com/ryanrozich/herdr-agent-threads/issues/154)) ([b58199e](https://github.com/ryanrozich/herdr-agent-threads/commit/b58199eb12976904b75880d74856ccf32ee15b1e))
* TRD-10 — Readers should be able to read pasted output and line breaks in their message bubbles ([#177](https://github.com/ryanrozich/herdr-agent-threads/issues/177)) ([c1504ce](https://github.com/ryanrozich/herdr-agent-threads/commit/c1504cec0ebfb06fa0a78c09d2f28972352e8916))


### Bug Fixes

* a character across a 4 KB piece of a transcript line no longer shows as U+FFFD ([#171](https://github.com/ryanrozich/herdr-agent-threads/issues/171)) ([6edd939](https://github.com/ryanrozich/herdr-agent-threads/commit/6edd9395d3d8774745b208d9ed787e49e62246de))
* a double press on a closed turn selects a word instead of opening the turn ([#172](https://github.com/ryanrozich/herdr-agent-threads/issues/172)) ([531d231](https://github.com/ryanrozich/herdr-agent-threads/commit/531d23148dba7545835a59e39f06285b1d6329b7))
* a transcript line longer than the reader's chunk is read whole, or skipped past 64 MB ([#174](https://github.com/ryanrozich/herdr-agent-threads/issues/174)) ([ae7c513](https://github.com/ryanrozich/herdr-agent-threads/commit/ae7c5135797426d2e15f88e8157ee8b77a428a0c))
* **atif:** find nested subagents, keep wake-up steps, write whole results ([#167](https://github.com/ryanrozich/herdr-agent-threads/issues/167)) ([b53e6e8](https://github.com/ryanrozich/herdr-agent-threads/commit/b53e6e87da977fefcb330f129232362573d4ef6d))
* **keys:** the page keys on one line, and the sheet shows when there is more ([#170](https://github.com/ryanrozich/herdr-agent-threads/issues/170)) ([bc28b40](https://github.com/ryanrozich/herdr-agent-threads/commit/bc28b40ce8c71ae4a86030cf3fdfabbf7a580465))
* **links:** one slow run under load no longer turns a plain rule off ([#145](https://github.com/ryanrozich/herdr-agent-threads/issues/145)) ([0e80e7f](https://github.com/ryanrozich/herdr-agent-threads/commit/0e80e7ffa7ed0749abd462c59a040da5c4620c52))
* make Catalyst settings pass ingest ([f90fd52](https://github.com/ryanrozich/herdr-agent-threads/commit/f90fd523445c91aa1355de14d3429429604ae2ee))
* **paste:** the closing tag closes a paste wherever it is on its line ([#203](https://github.com/ryanrozich/herdr-agent-threads/issues/203)) ([f20754d](https://github.com/ryanrozich/herdr-agent-threads/commit/f20754d3ec82db197edb0328c404ddc6f9e78c11))
* **release:** a push that leaves the release pull request as it is no longer fails the Release run ([#199](https://github.com/ryanrozich/herdr-agent-threads/issues/199)) ([e59c423](https://github.com/ryanrozich/herdr-agent-threads/commit/e59c42357a4b1e63c4d8e0d71bb7bf621e8aacd3))
* **select:** a bottom scroll queued just before a highlight starts no longer runs ([#146](https://github.com/ryanrozich/herdr-agent-threads/issues/146)) ([c61603e](https://github.com/ryanrozich/herdr-agent-threads/commit/c61603ef7b365f18b82446c575de57d258f1b4f2))
* **select:** a hold for a highlight is counted, not timed; the link rule test covers the long probes ([#200](https://github.com/ryanrozich/herdr-agent-threads/issues/200)) ([574a2f8](https://github.com/ryanrozich/herdr-agent-threads/commit/574a2f8cc61edba21c6e63792646311e6131d5b7))
* **settings:** the card never grows when the pane shrinks ([#169](https://github.com/ryanrozich/herdr-agent-threads/issues/169)) ([b356e85](https://github.com/ryanrozich/herdr-agent-threads/commit/b356e856851e0cc0f4357a1f7256ced5cacd674d))
* **settings:** the card stays inside a very short pane, its foot always shown ([#168](https://github.com/ryanrozich/herdr-agent-threads/issues/168)) ([3a24f10](https://github.com/ryanrozich/herdr-agent-threads/commit/3a24f10f9a284463ffd043e2a6218a8ed826d406))

## 1.0.0 (2026-11-18)

The first release, cut by hand. What it holds is in [docs/release-notes.md](docs/release-notes.md) and on the [v1.0.0 release](https://github.com/ryanrozich/herdr-agent-threads/releases/tag/v1.0.0). From here on, release-please writes this file from the titles of the pull requests merged since the last release.
