# vdx

**A thin layer over existing tools: a unified lifecycle vocabulary + a
versioned maturity rubric with drift detection + a structured manifest for
the AI agent.**

> Working name. Subject to rename.

---

## The problem

AI lifted the parallelism ceiling: instead of one primary stack (PHP), the
same developer now juggles dozens of products at once across PHP, Node,
Python, and Go. That creates two compounding pains:

1. **Operational friction.** Every project has its own way to "bring up /
   shut down / rebuild / run tests." The depth and vocabulary of commands
   varies wildly from repo to repo.
2. **Quality drift.** There is no objective measure of maturity. As the
   personal quality bar rises, older projects quietly fall behind, and
   there is no place to notice it.

## Concept

vdx is built as a **combine** of ready-made tools. Custom code goes only
into the things nobody else does — which is precisely why vdx exists.

### The defensible core — four things

| # | What | Why nothing off-the-shelf covers it |
|---|------|--------------------------------------|
| 1 | Normalized verb vocabulary `up / down / build / test / check / fix` | task runners (mise/Task/just) don't prescribe a vocabulary |
| 2 | **Versioned maturity rubric + drift engine** | Soundcheck/Cortex/OpsLevel mutate the standard live; they don't work locally or on third-party repos |
| 3 | **Shared-infra orchestration** (Global Traefik as a dependency of `up`) | no runner models cross-repo dependencies |
| 4 | A structured, executable manifest for the AI agent | AGENTS.md is deliberately prose; Claude Code skills (vdx-discover) react to project context |

> **What vdx will NOT do:**
> — ship its own task runner (mise already does this polyglot and well);
> — claim "discover-and-cache" as a novel loop (Claude Code auto-memory
>   already writes findings between sessions natively; vdx's novelty is
>   that the recorded path is *structured and executable*, not prose).

## Install

Prerequisites:

- **Node.js** ≥ 22 (the CLI ships as ESM TypeScript via `tsx`, no build step required). A project may pin an older node for itself (`.nvmrc` with fnm or nvm, mise): vdx then runs on the node it was installed with, and the project's commands keep the project's node.
- **[mise](https://mise.jdx.dev/getting-started.html)** — vdx delegates lifecycle execution to `mise run <verb>`.
- **git** — for `vdx audit` rubric resolution (`github.com/.../vdx-rubric-vodmal@<tag>`) and for `vdx publish`.

Then pick one — same binary, same behavior, different trade-offs:

```bash
# A. Daily-use install (recommended for any repeated `vdx <verb>` workflow)
npm i -g @vodmal/vdx-cli
vdx audit

# B. Zero-install, run from anywhere (recommended for CI, one-shot trial,
#    onboarding a teammate, or any "I just want to look")
#
# NOTE: `-p` is required because the binary `vdx` doesn't match the scoped
# package name `@vodmal/vdx-cli` — npx can't auto-infer the entry point.
npx -y -p @vodmal/vdx-cli vdx audit
```

Rule of thumb:

- **Global** when you run `vdx` many times per session — pays no per-invocation latency.
- **npx** when you don't want a global install or you're in a clean / ephemeral environment (CI runner, fresh VM, someone else's laptop). Each `npx` call adds ~200–500 ms for resolve+stat.

Either way you get two binaries: **`vdx`** (the CLI) and **`vdx-mcp`** (the MCP server consumed by the Claude Code plugin — the plugin starts the installed `vdx-mcp` when it is on PATH and falls back to `npx`, so plugin users never need a global install).

**Run `vdx doctor` first.** It checks your environment (Node version, `vdx` on PATH, git, mise, npm auth, container runtime, Claude Code plugin; in a project — whether the git hooks it declares are on in this clone, the commit author, and with origin on GitHub the token vdx asks GitHub with; with a profile — whether your personal hooks run on this machine) and shows you exactly what to install or configure before using anything else. `vdx doctor --fix` writes the profile's personal hooks (`git.hooks`: your own gates for every repository, kept in git's user config — Git 2.54) into `~/.gitconfig`; `vdx doctor --check` is the one-line form the Claude Code plugin hands the agent at session start.

## Quick start

```bash
# 1. Score any project against the owner baseline rubric
vdx audit

# 2. Generate a mise.toml that wires native scripts to vdx's 6 verbs
vdx init

# 3. Run lifecycle verbs (pass-through to `mise run <verb>`)
vdx build
vdx test
vdx check
vdx up    # bring services up
vdx down  # tear down

# 4. Publish a library (Node MVP; PHP/Python coming in Y.3)
vdx publish minor   # bump (+lock), npm publish (OTP or browser), git commit+tag+push, wait for the registry
vdx push            # push; a GitHub branch that requires checks takes the commit once CI passes it

# 5. Check your local environment (Node version, mise, git, docker, Claude Code plugin)
vdx doctor

# 6. Start your agent in a project, the way your profile says (see below)
vdx ai

# 7. Move projects into a folder on all your machines, Claude Code memory and conversations along
vdx move ~/work/app ~/work/clients/
vdx take ~/work/app --in clients   # onto the desk (move.desk); a link stays on the shelf (move.shelf)
vdx shelve ~/desk/clients/app      # back onto the shelf, where its link is; its own work kept beside it
vdx clone git@host:group/app.git   # a new clone straight onto the shelf, or the one already there
vdx take --resume                  # goes on with a move that a reboot or a kill interrupted (vdx doctor names it)

# 8. What each plugin, MCP server and skill costs a session at its start, and how often it is called
vdx plugins                        # what was never called: "switch off?", with the command or setting; only reads

# 9. What a command does, before running it; an unknown option is refused (exit 2)
vdx init --help
```

`vdx init` works deterministically on Node/PHP/Python/Go/Ruby projects. For unknown or `meta` (monorepo-with-subpackage) stacks, pass `--stack <id>` or — preferably — invoke vdx inside Claude Code with the plugin installed and let the `vdx-discover` skill bootstrap interactively.

## Starting an agent: `vdx ai`

`vdx ai [path]` starts *your* agent in a project — which agent, with which permissions, and whether inside tmux is personal, so it comes from your own profile, never from the CLI. The profile is `vdx-environment.yaml` from your rubric set, found via `$VDX_ENVIRONMENT` or `~/.vdx-environment.yaml`. Without one, `vdx ai` starts a plain `claude` (or `codex`) in the current terminal.

```yaml
# ~/.vdx-environment.yaml
agent:
  command: claude                       # or codex, or anything
  args: [--dangerously-skip-permissions]
  resume_args: [--continue]             # a start continues the last conversation
  when:                                 # per-project flags, decided by rubric predicates
    - id: echelon-channel
      if: {config_value: {path: signals/sources.yaml, jsonpath: mail.watch}}
      args: [--dangerously-load-development-channels, plugin:echelon@echelon]
      confirm:                          # the prompt this flag causes, answered in tmux
        - {screen: "Loading development channels", keys: [Enter]}
    - id: hq-idle-compaction            # only in the HQ session (vdx ai --hq; vdx 0.67+)
      if: {has_file: {path: signals/sources.yaml}}
      session: hq                       # hq | intercom | focused
      args: [--settings, '{"idleCompaction":true}']
session:
  multiplexer: tmux                     # falls back to this terminal without tmux
  name: "{project}@{host}"              # {host} = $VDX_HOST or the short hostname
  project_names:                        # {project}: [_.vdx] name in mise.toml, then these, then the repo name
    - {file: "~/.claude/vdm/intercom/_registry/{repo}.json", jsonpath: names.0}
git:
  author_pool: ["~/AI Projects", "~/PhpstormProjects"]   # where to look for a commit author to propose
```

A start continues the project's last conversation with `resume_args`, so after a reboot a plain `vdx ai` brings the agent back where it was; with nothing to continue, the agent starts without them, and `vdx ai --new` starts a new conversation — next to the project's running agent, in a tmux session of its own (`<name>-2`, `-3`, …), when one runs (vdx 0.25+; a new window of the project's session before 2026-10-19 — attaching moved every terminal on that session to it); a session another terminal shows is not taken either, agent or not — its windows may hold ssh to agents on another machine (vdx 0.53+). For Claude Code vdx picks the conversation itself: each one carries the machine it was last started on, the conversations running right now are asked of the other machines over ssh, and another machine's conversation is continued on that machine. A plain `vdx ai` is silent in three cases only (vdx 0.44+), and from 0.52 only while no HQ session of the project runs that no terminal at your seat shows: one agent of the project runs on all the machines and no terminal at your seat shows it — it attaches; none runs and the newest conversation is this machine's and not finished — it continues it; the project has none — a new one. Otherwise it shows one list: the agents running on every machine, with their state (working, waiting, a draft in the input line, empty since `/clear`, finished with a wrap skill of `session.wrap_skills`, idle N days) — each named as the cmux sidebar names its session (the machine's mark from the profile's `session.machine_icons`, then the session without `@<machine>`; vdx 0.53+) and with the mark the sidebar shows for its state (⏳ ✋ ✅ 🆕 🕸️ 💤, and 🎯 📬 👑 for the mode; vdx 0.51+) — and which seat's terminal shows them, then the newest conversations nobody runs, with their machine as a word (the mark stands only before what runs now), ✅ when finished, `left after a look` when its last word in the machines' `history.jsonl` is `/clear`, more than a day after anything typed (vdx 0.57+; Enter passes it by), and 🎯 with the last topic when focused, and how many more there are (`a` — all); Enter takes the marked row, never one a terminal at your seat already shows, and a conversation whose copy here is behind its machine's (Syncthing has not brought it yet) is continued on that machine. `vdx ai --list` prints that list and starts nothing, with the command under each row that reaches it from here (vdx 0.51+); the other machine's part comes from its `vdx ai --report`. `/<phrase>` at the list's question, or `vdx ai --find "<phrase>"` (vdx 0.45+), lists the conversations whose replies — the person's and the agent's, as the screen shows them — have the phrase, with the text around it: a piece of a screen left after tmux fell finds its conversation, whatever its case and line breaks; without a terminal it prints them with the command that reaches each. After the tmux server fell — a crash, a `kill-server`, a reboot — a plain `vdx ai` (vdx 0.46+) opens the list with what it took down and Enter (`r`) brings those agents back, each in its tmux session, conversation, mode and topic, an empty or wrapped one as a place in a new conversation; in a project where the profile's `session.restore_all` holds, every agent of the machine, elsewhere the project's own. A start past the list (`--new`, `--focused`, `--conversation`, `--restart`) says what tmux took down in the same rows, and one started from another machine (`vdx ai@lft`) says it from there: `tmux on lft`, and `ssh lft vdx ai --restore` to bring them back (vdx 0.53+). `vdx ai --restore` brings back every one without a question, and a terminal `vdx ai` attached waits for its session and attaches again once it is back (vdx 0.47+). From 0.59 it brings back whatever fell — tmux, cmux or the machine — in one go: the agents here, then the same on the profile's other machines over ssh, then the cmux tabs here that lost their sessions (a tab at its shell gets `vdx ai --tab` typed into it, a tab cmux lost opens again in its folder; a tab with no note of vdx goes back into the tmux session cmux noticed in it before cmux last started), then, run in one of those tabs, that tab; cmux takes this only from its own tabs, so from tmux the tabs are named with where to run it, and in a cmux tab a plain `vdx ai` lists those tabs and `r` does the same as `--restore`. After cmux restarted, a tab goes back into its session with `vdx ai --tab` (vdx 0.53+): while `vdx ai` holds an attach in a cmux tab it notes the session in `~/.local/state/vdx/cmux-tabs/<CMUX_SURFACE_ID>.json` (one on another machine by its mark `@vdx_tab`) and drops the note when the attach ends; gone down with cmux, or refused by tmux (vdx 0.59+), it leaves the note, and the tab's shell, started again, goes back — the station's zsh runs `vdx ai --tab` when the note is there, and the tab waits for its session while a restore after a reboot brings it back (vdx 0.59+); a tab with a local session cmux 0.65+ brings back itself (it types `cmux restore --surface` into it) is left to cmux, and a session keeps the marks of every tab that showed it (vdx 0.56+). vdx knows what ran from its own record: the plugin's session-start hook writes one per agent pane, under the tmux server it runs in, in `~/.local/state/vdx/` — Claude Code removes its session files when tmux goes. `--new` and `--focused` take an empty session of the project (nothing typed since `/clear`) before starting one more next to it. `--conversation <id>` names one, and attaches to the agent in it or starts one next to the running ones. A second `vdx ai` finds the running agent by its process instead of starting another. An agent running without the flags the profile asks for is a question in a terminal: Enter attaches to it as is, `r` restarts it with the profile in the same tmux pane, resuming the conversation, `q` leaves it; without a terminal it is reported (exit 3) and left alone. `vdx ai --restart` restarts it without asking; run inside an agent's session (its shell, `!` at its prompt) it restarts that session, from a vdx apart from its pane, and with several agents, none its own and no terminal, it restarts none and prints the line for each (vdx 0.52.1+). `vdx ai --focused` starts a session nothing wakes: the agent, its hooks and MCP servers get `VDX_FOCUSED=1`, and the profile's rules marked `wakes: true` (the echelon channel flag) are left out; it is a new conversation, next to the running agent (vdx 0.25+), and `--focused --conversation <id>` returns to it; a running agent keeps its mode until `--restart` sets another, and `--restart --focused` keeps the conversation it is in (vdx 0.59+; before, a restart for a profile's flag cost a focused session its conversation), `--new` with it starts a new one. One started with `--detach` — an HQ's step — ends itself with `vdx ai --close` once its step is done, and `--focused --detach` starts a new conversation without asking while the project's agent runs on another machine (vdx 0.56+); one you started or attached to from a terminal stays, and so does one you wrote in (vdx 0.86+: a wake from another session and the start's own first prompt are not yours). Who started an agent, from which tmux session, and the fingerprint of the first prompt it sent are options of its tmux pane — `@vdx_by`, `@vdx_by_session`, `@vdx_opening` — that `vdx ai@<host>` carries to the other machine and a restart into a new conversation sets anew (vdx 0.86+). A focused start of yours asks first while an agent's step runs in the same tree on another machine, whatever its topic: `.git` goes between the machines by Syncthing (vdx 0.86+). `vdx ai --focused "<topic>"` (vdx 0.41+) gives it a topic: the option `@vdx_topic` of the agent's tmux pane (vdx 0.59+; of its tmux session before, where a second agent in the session put its topic over the first's), which the terminal's title can show, and a new conversation opens with it as its first prompt (vdx 0.49+), unless `--prompt "<what to do>"` names another (vdx 0.60+: the topic is what lists show and other agents compare, so a few words of the subject, and what to do goes apart); without one a terminal asks, and Enter leaves it to the agent, which takes it from the first message; a focused session already on that topic here is the one `vdx ai --focused "<topic>"` attaches to (vdx 0.51+), and a topic not the same letter for letter is a search (vdx 0.58+): the focused sessions running on a topic that shares words with it are rows of a question, a number attaches to one, Enter starts a new one on the topic typed — with no topic, every focused session is a row and the text typed is the new one's topic; a restart keeps the session's topic, `--conversation` brings back the conversation's, and the same command run by the session's own agent changes it and starts nothing; attached from a cmux terminal, the workspace shows the topic as its description while `vdx ai` holds the attach (vdx 0.43+). The Claude Code plugin brings the topic with every message of the person's in that session, and the agent keeps the conversation in it: a message off it gets a first line saying so and a place to put it aside, and edits, commits and letters off the topic wait for the person's word. `vdx ai --intercom` (vdx 0.36+) starts the project's intercom session: `VDX_INTERCOM=1`, a new conversation that opens with the profile's `agent.intercom_args`, in a tmux session of its own (`<name>-intercom`), one per project and machine; letters and wakes for the project go there, so the person's own session stays quiet. The agent that has a letter and nobody to wake starts it with `vdx ai --intercom --detach <project>`; the prompts the profile names (`confirm`) are waited for while the start is under way, a slow login shell too, and a detached start answers one a running agent still waits on (vdx 0.52+); every other start leaves it alone and does not continue its conversations; inside it, `vdx ai --close [--waiting <n>]` ends it and marks the project's other tmux sessions with the questions still waiting for the person. One the person started or attached to from a terminal stays (vdx 0.48+), and one they wrote in (vdx 0.86+): `--close` leaves its pane, and `--restore` brings it back after tmux fell (vdx 0.52+). `vdx ai --hq` (vdx 0.49+) starts the project's HQ session, for what comes to it from outside: `VDX_HQ=1`, a new conversation that opens with the profile's `agent.hq_args`, in a tmux session of its own (`<name>-hq`), one per project and machine, with `@vdx_topic` as its sign. The person sits at it and keeps it running. In a hand — a project whose HQ is another one, as the access layer (`echelon hq`, found through the intercom directory) says — `--hq` asks to open that project's HQ session instead, and Enter does; without a terminal it refuses with that line, exit 2 (vdx 0.66+). `--hq` only narrows the choice to it (vdx 0.52+): on a plain start's list it is a row whose number attaches to it as it is, while Enter, a start without a terminal, `--new` and `--focused` leave it alone (before 0.52 the list named it with no key to it); `--restore` brings it back, and `--restart` keeps its conversation. `--hq --conversation <id>` brings it back to that conversation; while it runs here in another one, the named conversation goes on next to it as a plain session and the HQ session stays as it is — the same for Enter on a 👑 row of the list (vdx 0.78+; before, it attached to the HQ session). `--dry-run` shows the plan and the state of running agents, and for Claude Code the list and what a start without a terminal takes. `vdx ai@<host> [path]` does the same on another machine over ssh: that machine's `vdx`, profile and tmux, with the path taken under the home directory there; typed in a tmux pane here, it opens no tmux inside tmux: the terminal's tmux client gives way to the same command, which runs in the terminal itself (vdx 0.53.1+; nested before; with another terminal on that session it says how instead), and `--detach` only starts it; an agent that quits leaves a shell that names its tmux session. Without `@host`, `vdx ai` attaches only to an agent on this machine; the other machines — the profile's `session.machines` and those the conversations name — are asked over ssh what runs there, and a new conversation (`--new`, or none to continue) while an agent of the project runs on one of them starts only after a yes. On macOS `vdx ai` says before a start when the session cannot read `~/Downloads`, `~/Desktop` or `~/Documents` (a tmux server can hold that denial for all its sessions), with the profile's `session.folders_fix`. In a repo where git knows no commit author, `vdx ai` proposes one from the authors of the repos in `git.author_pool` and Enter writes it into `.git/config`; `vdx doctor` names it too. Every question of `vdx ai` goes by a flag, as Linux tools have it (vdx 0.58+): `-y`/`--yes` — vdx answers each itself (y to a `[y/N]` one, Enter to the rest) and says so; `--no-input` — none is put, as without a terminal, for agents. `vdx ai --help` prints the flags and where launch flags live; an unknown option is refused, and nothing starts. `vdx ai --check` tells the agent in its own session how the agent here is launched and whether this session carries the profile's flags, with the fix when not; the Claude Code plugin runs it at session start. For the cmux sidebar the plugin keeps the option `@vdx_state` of the agent's tmux session (vdx 0.50+, plugin 0.15+): `empty` or `finished`, the list's words from the same code, set by `--check` at session start and by `vdx ai --state` when a turn ends, unset when a prompt goes in and when the session ends. Format: [docs/specs/environment-format.md](docs/specs/environment-format.md); the owner's profile lives in [vdx-rubric-vodmal](https://github.com/VoDmAl/vdx-rubric-vodmal).

## Claude Code plugin

vdx ships a Claude Code plugin (MCP server + skill + hook) so the agent can call `vdx_build`, `vdx_audit`, etc. natively and bootstrap unknown projects.

Inline marketplace (this repo serves the plugin directly):

```jsonc
// ~/.claude/settings.json
{
  "extraKnownMarketplaces": [
    "github.com/VoDmAl/vdx/marketplace"
  ]
}
```

…or point at a local clone: `"/abs/path/to/vdx/marketplace"`. Then `/plugin install vdx@vdx` inside Claude Code.

The plugin gives you:

- **MCP tools** — `list_capabilities`, `vdx_up`/`down`/`build`/`test`/`check`/`fix`, `vdx_audit`, `vdx_record_success_path`.
- **`vdx-discover` skill** — auto-triggers when a project lacks `mise.toml` (or audits at L0/L1 on `lifecycle-interface`); walks native scripts, verifies them, records the success path.
- **`new-project` skill** — how an agent starts a project on the standard from the first session: the class in the manifest (`vdx init --kind site|sandbox|content`), the standard from `vdx audit` ("What next"), the steps outside the repository by letter to the project's HQ.
- **SessionStart hook** — `vdx ai --check`, `vdx doctor --check` and `vdx audit --check`: one line when the project's class is below its standard, or a young repository has no vdx manifest.
- **PostToolUse hook** — passive watermark of successful lifecycle runs into `~/.cache/vdx/last-success-path.log`.

## Architecture

| Layer | Tool | Decision |
|-------|------|----------|
| Task runner | **mise** | [D3](docs/decisions.md) |
| Capability manifest | `mise.toml` + vdx meta-block; projected into `AGENTS.md ## Commands` | [D4](docs/decisions.md) |
| Fact gathering for audit | OpenSSF Scorecard · Qlty CLI · MegaLinter (planned) | [D5](docs/decisions.md) |
| Scaffold-fix on own projects | copier (`copier update`, 3-way merge) — planned | [D5](docs/decisions.md) |
| Claude Code packaging | plugin: MCP server + skill + hook | [D6](docs/decisions.md) |

Full rationale and open questions live in [docs/decisions.md](docs/decisions.md).

## Scenarios

**Familiar stack.** `vdx up` → infra precheck → `mise run up` → native
command. Instant.

**Unfamiliar stack via Claude Code.** Through MCP, the agent knows the
project's 6 verbs and can invoke them without reading docker files.
`vdx audit` scores it against *your* rubric even in unfamiliar tooling.

**No manifest yet.** `vdx` falls back to detection — `make`/`composer`/
`npm` — and calls them directly. Once the agent finds a working success
path, a hook records it into `mise.toml` — the next run is instant.

**Drift.** The owner rubric moved forward → `vdx audit` shows the gap on
an old project. On your own repos, `copier update` applies the template
fixes; on third-party repos, it's a read-only report.

## Two-repo layout

| Repo | What | Release cadence |
|------|------|-----------------|
| **[vdx](https://github.com/VoDmAl/vdx)** (this) | dev hub: research, spec, evaluator (`cli/`), Claude Code plugin (`plugin/`) | changes often |
| **[vdx-rubric-vodmal](https://github.com/VoDmAl/vdx-rubric-vodmal)** | canonical owner-baseline rubric (`vdx-rubric.yaml`) | semver tags (`v0.3.0`+) |

Manifest references in projects, e.g. `baseline:
github.com/VoDmAl/vdx-rubric-vodmal@v0.3.0`, point at a specific semver
tag of the canonical repo. Sync rules between the two repos are documented
in [CLAUDE.md](CLAUDE.md) ("External repo").

## Current status: CLI v0.4.0 on npm, rubric v0.3.1, D12 (`publish`) MVP validated end-to-end

Spec D1–D12 ratified; core delivered in steps A–X.1.c within a single
working session (see [PROJECT_CHANGELOG.md](PROJECT_CHANGELOG.md) for the
full per-step log and [HANDOFF.md](HANDOFF.md) for live state). Highlights:

- **Step A** — rubric v0.2 + draft spec (format, predicate DSL, drift algorithm).
- **Step B** — canonical repo `vdx-rubric-vodmal` published on GitHub.
- **Step C** — native evaluator (TypeScript, ~600 LOC under `cli/src/`).
- **Step D** — evaluator tuned via smoke tests on 3 reference projects.
- **Step E** — `vdx init`: stack autodetect → mapping native tasks to the
  6 verbs → generation of `mise.toml` (no AGENTS.md — Claude Code users get the `vdx-discover` skill from the plugin instead).
- **Step F** — MCP server `vdx-mcp` on stdio with 9 tools.
- **Step G** — Claude Code plugin `vdx/plugin/` (`.claude-plugin/`,
  `.mcp.json`, skill, hook).
- **Step H** — dogfooding: vdx now has its own root `mise.toml`, baseline audit.
- **Step I** — stack detector sees depth-1 sub-packages (monorepo / dev hub).
- **Step J** — `applies_to` filter in rubric v0.2.2: stack-irrelevant axes
  get `drift_kind: excluded` and don't count toward overall.
- **Step K** — `[vdx].primary_subpackage` + `resolveSubpackageCtx` (O31 closed).
- **Step L** — `.github/workflows/ci.yml` + `npm test` alias (ci L0→L3).
- **Step M** — `matrix.node-version: [20, 22]` (ci L3→L4, first axis at max).
- **Step N** — CLI published on npm as
  **[@vodmal/vdx-cli](https://www.npmjs.com/package/@vodmal/vdx-cli)**;
  the plugin is now marketplace-ready (`npx -y -p @vodmal/vdx-cli@latest vdx-mcp`).
- **Step O** — O33 closed (subpackage stack lift): for axes with
  `applies_to`, the evaluator now uses the subpackage's stack instead of
  the root's. For vdx this removes the `excluded` mask from 5 stack axes →
  an honest score.
- **Steps P–U** — vitest harness (tests axis L0→L3), new
  `release-artifact` axis with `applies_when` lib/app gate (rubric
  v0.3.1, O34/O35 closed), `vdx init` transparency + monorepo fallback
  (O39 closed), CLI bumped to **v0.3.0** on npm.
- **Step V** — D12 (`publish`) accepted as 7th lifecycle verb after
  parallel landscape research; `vdx publish` lib-gated via the new
  `applies_when` predicate, stack-specific defaults institutionalized
  inside vdx (npm/composer/twine/cargo/gem) so users don't learn
  ecosystem-specific commands.
- **Step X.1.a–X.1.c** — D12 MVP for Node delivered and dogfooded:
  `executePublish()` runs the full pipeline (bump → `npm publish` with
  interactive OTP via `stdio: 'inherit'` → git commit + tag, no push) and
  was used to ship **[@vodmal/vdx-cli@0.4.0](https://www.npmjs.com/package/@vodmal/vdx-cli)**
  end-to-end.

### Research artifacts
| Artifact | File | Status |
|----------|------|--------|
| Onboarding for a new session | [HANDOFF.md](HANDOFF.md) | current |
| Research journal (Decided / Open / Observed) | [docs/decisions.md](docs/decisions.md) | current |
| Map of the CLI modules and how a call flows | [docs/architecture.md](docs/architecture.md) | current |
| Landscape of comparable tools (does / doesn't) | [docs/landscape.md](docs/landscape.md) | current |
| Maturity rubric v0.2 (calibrated) | [docs/maturity-rubric.md](docs/maturity-rubric.md) | current |
| Build-vs-adopt decision | [docs/decision.md](docs/decision.md) | current |
| Change log | [PROJECT_CHANGELOG.md](PROJECT_CHANGELOG.md) | maintained |

> Internal research artifacts above are kept in Russian — they are the
> author's working notes. The outward-facing surface (this README, the
> CLI README, plugin README, and canonical-rubric repo) is English.

### Core spec (v0.3.0)
| Document | What it specifies |
|----------|-------------------|
| [docs/specs/rubric-format.md](docs/specs/rubric-format.md) | Format of the `vdx-rubric.yaml` owner baseline + predicate DSL + `applies_to` |
| [docs/specs/manifest-format.md](docs/specs/manifest-format.md) | The `[_.vdx]` block in `mise.toml` (the older `[vdx]` is read too) + `AGENTS.md` projection |
| [docs/specs/overrides-format.md](docs/specs/overrides-format.md) | `.vdx-overrides.yml` for per-project overrides |
| [docs/specs/mcp-api.md](docs/specs/mcp-api.md) | Contract of the vdx MCP server |
| [docs/specs/drift-algorithm.md](docs/specs/drift-algorithm.md) | Level computation + drift algorithm |
| [docs/specs/vdx-rubric.example.yaml](docs/specs/vdx-rubric.example.yaml) | Mirror of the canonical instance (for documentation) |

## Dogfooding

vdx audits itself against its own rubric. The declaration in
[mise.toml](mise.toml) is `stack = "meta"` (documentation + a nested CLI
in `cli/`).

Current position: **overall L0**. The real blocker is the `ci` axis (vdx
lacked GitHub Actions until step L; the supporting axes still need real
artifacts). Five stack-specific axes (tests, static-analysis, code-style,
dependency-hygiene, mock-infra) correctly receive `drift_kind: excluded`
under the meta stack and don't count toward overall. Lifecycle-interface
is at L2 (3 of 6 verbs: build, test, check — up/down/fix are absent by
design, vdx is not a service).

Next steps inside `vdx`: real tests (vitest), CI workflow, and sub-package-aware
predicates (O31) so the nested `cli/` is audited as a Node project. The
full list of open questions lives in [docs/decisions.md](docs/decisions.md)
and [HANDOFF.md](HANDOFF.md).
