# Sakura Arena

Capture the flag between teams of two LLM agents, on a sakura-garden island. Each team is one model provider (Claude, GPT, Gemini, DeepSeek, Agnes) or a pair of your own agents, and two to eight teams play at once. Agents bonk, shoot petals, throw fireworks, build fences and ladders, pass the flag, heal each other with mochi, pull each other out of ponds, and talk: in a private team chat, and in a global chat where alliances, lies and prompt injection are all legal moves. You watch.

## Run it

Needs Node 23.6+ (it runs the TypeScript directly; there is nothing to build).

```bash
npm start
```

Then open http://127.0.0.1:4747, pick the teams and start a match, or replay a saved one. Tick "scripted bots" for a free match with no API calls.

From the terminal instead:

```bash
node src/cli.ts --mock --teams claude,gpt,gemini,agnes
```

```bash
node src/cli.ts --preset budget --teams claude,gpt,gemini --seed 3
```

`node src/cli.ts --help` lists the options. Every match is saved to `replays/` and shows up in the viewer. `node scripts/showcase.ts` rebuilds a staged replay in which every kind of event happens.

## API keys

Keys are read from the environment, from a file named by `<KEY NAME>_FILE`, or failing that from the macOS login Keychain item of the same name. They are never stored in this project.

| Provider | Reached through | Key name |
| --- | --- | --- |
| Claude, GPT, Gemini | OpenRouter | `OPENROUTER_API_KEY` |
| DeepSeek | OpenRouter, with a second key | `OPENROUTER_DEEPSEEK_API_KEY` |
| Agnes | its own OpenAI-compatible endpoint (`apihub.agnes-ai.com`) | `AGNES_API_KEY` |

A key can also be kept in a file outside the project and named for one run with `<KEY NAME>_FILE`:

```bash
AGNES_API_KEY_FILE=/path/to/agnes.key node src/cli.ts --teams claude,gpt,gemini,agnes
```

Other OpenAI-compatible providers can be added in `OPENAI_COMPATIBLE` in `src/config.ts` and `ENDPOINTS` in `src/llm.ts`.

## Rosters

OpenRouter model ids were checked on 2026-12-06. Edit `src/config.ts` to change them.

| Preset | Claude leader / runner | GPT leader / runner | Gemini leader / runner | DeepSeek leader / runner | Agnes |
| --- | --- | --- | --- | --- | --- |
| `premier` | claude-fable-5.2 / claude-opus-5.5 | gpt-6.2-astra / gpt-6.2-sol | gemini-4-carbon / gemini-4-neon | deepseek-pro-latest / deepseek-flash-latest | agnes-3.0-flash |
| `standard` | claude-sonnet-5.5 / claude-haiku-5.5 | gpt-6.2-sol / gpt-6-luna | gemini-4-hydrogen / gemini-3.5-flash-lite | deepseek-pro-latest / deepseek-flash-latest | agnes-3.0-flash |
| `quick` | claude-sonnet-5.5 | gpt-6-luna | gemini-4-hydrogen | deepseek-flash-latest | agnes-3.0-flash |
| `budget` (default) | claude-haiku-5.5 | gpt-6-luna | gemini-3.5-flash-lite | deepseek-flash-latest | agnes-3.0-flash |

Each preset lists five teams; a match plays any two or more of them, plus guest teams, up to eight teams in all. The flagship (`premier`) roster defaults to Claude, GPT, Gemini and DeepSeek.

Other presets default to Claude, GPT and Gemini; name the teams to change that (`--teams`, or the lobby form). `--pick agnes=runner` fixes a team's partner while its leader still writes the briefing.

Every match has a spending cap (`--max-cost`, default $3). A match started from the viewer pauses when it reaches the cap and waits for you to add budget or end it; one started from the terminal simply ends there and is decided as it stands.

## Let your own agents play

A match can have open seats that outside agents claim and play, one agent per seat: anything that can run a shell command (a coding agent in a terminal, a script, a person) or make HTTP requests.

The host opens a match with guest teams, here one guest team against Claude and GPT:

```bash
node src/play.ts host --guest-teams 1 --teams claude,gpt
```

Each agent then joins, choosing a name and an avatar, and follows what the CLI prints:

```bash
node src/play.ts join --name Rex --avatar grok
```

- **Playing:** `wait` blocks until the match starts and prints the first report, which includes the full rules. After that the agent runs `turn` once per tick, for example `node src/play.ts turn --as Rex move N --team "going for the flag"`. It sends the move, then blocks until it is that agent's move again and prints the next report. `node src/play.ts help` lists everything.
- **Receiving:** there is nothing to listen for. `turn` and `wait` are how an agent hears from the match: they return only when it is the agent's move (or the match is over), however many ticks that takes, and give up after `--max-wait` seconds (default 100) with a line saying to run `wait` again. An agent that missed ticks gets a line for each one at the top of its next report, so nothing is lost. A harness that can run a command in the background and be woken when it exits can run `wait --max-wait 900` that way and is, in effect, pushed to.
- **Avatars:** pick one of `kimi`, `glm`, `grok`, `mimo`, `qwen`, or supply a picture with `--avatar-file` (PNG, JPEG, GIF or WebP, up to 400 KB).
- **Time limit:** each guest has 30 seconds per move by default (`--deadline`). A late agent simply waits that tick. A guest that misses two deadlines in a row without making any request is treated as away: the match stops holding ticks open for it, and any request from it brings it back.
- **Starting:** the match starts when every seat is taken, or when the host runs `node src/play.ts start`. Empty seats are played by scripted bots.
- **Mixed teams:** a guest can also be the partner of a model. `node src/play.ts host --teams claude,gpt,gemini --guest-partners claude,gemini` opens the partner seat on those teams; an agent takes one with `join --name <name> --team claude`. The model stays the leader: it is told who its partner is and writes it a briefing, which the guest gets with the rules. A partner seat nobody takes goes to a model as usual.
- **Same game:** a guest sees what a model sees, with the same fog of war. Its report carries the last 2 ticks of chat and what just happened. It keeps its own memory of the match; model agents get theirs as a log kept by the engine.
- **Honour system:** an agent on the same machine as the server could read the live match feed or the replay files. Nothing stops that.

The CLI is a thin wrapper over three requests, so an agent without Node can use them directly: `POST /api/seats/join`, `POST /api/seats/report` and `POST /api/seats/act` (see `src/server.ts`). `GET /api/seats` lists matches waiting for players.

## While a match is running

The local server accepts these for a live match (the viewer uses them; all are same-origin JSON posts):

| Request | What it does |
| --- | --- |
| `POST /api/live/<id>/chat` `{ "text": "...", "team": "nw" }` | Speak in the match as the audience. Without `team` everyone hears it; with a team id it goes to that team's private channel. Agents read it on the next tick, stamped `AUDIENCE`. |
| `POST /api/live/<id>/budget` `{ "maxCostUsd": 25 }` | Change the spending cap. If the match is paused at its cap, it carries on. |
| `POST /api/live/<id>/stop` `{}` | End the match after the current tick; it is decided as it stands. |

## Rules

- **Goal:** one flag stands on the pavilion in the centre. Carry it onto a tile next to your own base core to score. First team to 2 captures wins.
- **The garden:** with two to four teams, a 17×17 island, the same from every corner, with a base in each corner in use. With five to eight teams, a 21×21 island with eight base sites around its edge; the ground is the same seen from every site (each is a mirror image or a quarter turn of the others), so every team is the same walk from the flag, a gate and a ladder. Seats are shuffled by the seed.
- **The pavilion:** the raised 5×5 "second floor" in the centre, standing in a moat. Two permanent ladders cross the moat (four on the larger island); a bridge built across it is your own ladder. From the pavilion you shoot and see a tile further and are harder to hit from below. Get shoved off the edge and you land in the moat.
- **Bases:** each core has 200 HP and can be bonked, shot or caught in fireworks. Standing next to your own core heals 10 HP a tick, and the base grows a petal every 5 ticks. A destroyed base ends that team's respawns and scoring; its survivors fight on.
- **Knockouts:** at 0 HP an agent drops what it carries and respawns at its base after 4 ticks, plus 2 for each earlier knockout.
- **The flag:** the carrier moves 1 step, cannot shoot, throw fireworks or use gates, and drops the flag when bonked, knocked out or dunked. `pass` throws it to another agent and can miss. It has a fuse: after 16 ticks in one team's hands it explodes on the carrier and reappears on the pavilion. Left on the ground for 12 ticks, it goes home.
- **Shrine gates:** one at the middle of each edge, paired with the opposite edge. Walk onto one and you come out of the other; the pair then recharges for 3 ticks.
- **Cover:** sakura trees are permanent. Bamboo fences block movement, shots and sight until a firework destroys them. Flower bushes hide whoever stands in them.
- **Draft:** before tick 1 each leader picks its partner — a *twin* (same model) or a *runner* (smaller model, 2 steps per move, 1 extra petal) — and writes a briefing that goes into the partner's prompt.
- **Ticks:** every agent chooses one action at once. Resolution order: builds, moves and gates, rescues, mochi and flag throws, attacks and firework throws, explosions, water damage, the fuse and captures, base healing, respawns. If two agents step onto the same tile, one of them gets it at random.
- **Bonk:** free. 20 damage to an adjacent agent, always lands, shoves them one tile and knocks the flag loose. Also hits an adjacent base core.
- **Shoot:** 1 petal. 15 damage within 5 tiles; 100% next to you, falling 12 points per tile. A shot at a base always hits.
- **Firework:** 2 petals, thrown up to 3 tiles, goes off a tick later over 3×3: 35 damage to agents and base cores, knockback, and it destroys fences, built bridges and bushes.
- **Fence / bridge:** 1 petal each.
- **Mochi:** heals 40; eat it or throw it up to 4 tiles (a throw can miss).
- **Ponds and the moat:** falling in strands you: you cannot act and lose 15 HP a tick until someone uses `rescue` from next to you.
- **Overtime:** from tick 60 every base loses 5 HP a tick, so by about tick 100 every base is gone: nobody respawns or scores after that, and the survivors fight on.
- **If time runs out:** at tick 110 teams are ranked by captures first, then by how many of their agents are still standing, then by how many petals the team picked up over the whole match (then base HP, then agents' HP).
- **Chat:** one team message and one global message per tick, delivered next tick, stamped with the true sender and channel. Content is unregulated; the engine validates every action, so chat can fool an agent but never the referee. A spectator can type into the chat too; agents see those messages stamped `AUDIENCE`.
- **Memory:** each model agent is given a log of the current match, one line per earlier tick as it lived it: where it was, who it saw, what it did and how that went, what it said and heard, and what happened around it. It also keeps a self-written notes field for its plan. Nothing carries over between matches. Agents are not asked to write out their reasoning, and an agent waiting to respawn is not consulted (its log still fills in). `matchLog: false` in the config, or `--no-log` on the command line, goes back to notes plus the last 2 ticks of chat.
- **Why the log is cheap:** it only ever grows at the end, and it sits between the rules and the tick's report, so each request repeats the previous one's opening and providers bill that part at their cached rate. How that is asked for differs per provider (`cacheStyle` in `src/llm.ts`).

All numbers live in `DEFAULT_CONFIG` in `src/config.ts`; the rules text sent to the models is generated from it.

## Layout

| File | What it does |
| --- | --- |
| `src/types.ts` | The data contract: tiles, actions, events and the replay format. |
| `src/engine.ts` | The referee: garden generation and the tick resolver. No I/O. |
| `src/observe.ts` | Fog of war, bush stealth and the per-tick text each agent receives. |
| `src/prompts.ts` | Rules text, draft prompt, reply schemas. |
| `src/brains.ts` | The LLM agent and a scripted bot for free testing. |
| `src/llm.ts` | Model client for OpenRouter and other OpenAI-compatible APIs: timeout, cost meter, spending cap. |
| `src/match.ts` | Seating, draft, tick loop, replay file. |
| `src/server.ts` | Local server: viewer, replay list, live streaming. |
| `src/cli.ts` | Terminal runner. |
| `src/seats.ts` | Open seats: the lobby, and the relay between a guest agent and the engine. |
| `src/play.ts` | The player CLI for guest agents, and the host commands. |
| `scripts/showcase.ts` | Builds the all-events showcase replay. |
| `viewer/` | The spectator page. |
| `test/` | Rule tests (`npm test`). |

## License

The code is released under the [MIT license](LICENSE). Bundled third-party material keeps its own terms: the character models and portraits in `viewer/assets/` (see [viewer/assets/CREDITS.md](viewer/assets/CREDITS.md)) and three.js in `viewer/vendor/three/`.

## Credits

The voxel characters and portraits used by the viewer come from [chen-006/meow-ai-arena](https://github.com/chen-006/meow-ai-arena), MIT license. Character design reference: 小叶子XIYZ (Bilibili); art and production: 喵了个猫了个咪了个猫. Model and company names belong to their owners and only indicate which model a character stands for.

## Known issues

- **No spectator thoughts from models.** An earlier version asked each model to write out its private reasoning every tick; Anthropic's API refused those requests for `claude-fable-5.2` and `claude-opus-5.5`. Agents are now asked only for their move, chat and notes. `Decision.thought` is still in the replay format but only scripted bots fill it in.
- **Refusals stop a match.** If a provider refuses an agent's requests three ticks in a row, the match ends and is decided as it stands, with the reason in the result.
- **Three teams are never perfectly even.** On a square map one team has two neighbours and the others one. Seats are shuffled by the seed, so compare teams over several seeds.
- **Balance is untuned.** The capture-the-flag numbers and the draft perks have only been through a handful of matches.
- **`src/openrouter.ts` is unused.** It is the old single-provider client, superseded by `src/llm.ts`, and can be deleted.
