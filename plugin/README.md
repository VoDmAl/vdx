# vdx — Claude Code plugin

Plugin v0.7 that exposes the vdx lifecycle interface and maturity audit
to Claude Code as MCP tools, tells the agent at session start how it is
launched in the project (`vdx ai`), and ships the `vdx-discover` and `vdx-ai`
skills plus a PostToolUse hook for success-path logging.

## Components

```
plugin/
├── .claude-plugin/plugin.json       # plugin manifest
├── .mcp.json                        # vdx-mcp stdio server (installed, else via npx)
├── skills/vdx-discover/SKILL.md     # discover-and-record workflow
├── skills/vdx-ai/SKILL.md           # how the agent is launched: vdx ai + profile
├── hooks/hooks.json                 # SessionStart; UserPromptSubmit; Stop; SessionEnd; PreToolUse on Bash; PostToolUse on vdx_up
├── scripts/session-start.sh         # SessionStart: `vdx ai --check` → agent context
├── scripts/focused-topic.sh         # UserPromptSubmit: a focused session's topic with every message
├── scripts/session-state.sh         # UserPromptSubmit, Stop, SessionEnd: @vdx_state for the cmux sidebar
├── scripts/clone-place.sh           # PreToolUse on Bash: a git clone past the shelf and the desk is refused, vdx clone named; so is a git worktree prune or remove of a tree living on another machine
└── scripts/record-success-path.sh   # PostToolUse hook script
```

The MCP server lives in [`@vodmal/vdx-cli`](https://www.npmjs.com/package/@vodmal/vdx-cli)
on npm. `.mcp.json` starts the installed `vdx-mcp` when it is on PATH, and
`npx -y -p @vodmal/vdx-cli@latest vdx-mcp` otherwise — no local clone of vdx
required, and no npm round-trip per session where vdx is installed. The
project is `${CLAUDE_PROJECT_DIR}`, else the server's working directory. In
practice (Claude Code, 2026-10-04) the variable is not substituted for a
plugin's MCP server: it runs `--project .`, started in the session's project
directory.

## Local installation (development)

The plugin is local-first. There are two ways to wire it up:

### Option A — one-shot session (no persistent install)

Launch Claude Code with `--plugin-dir`:

```bash
claude --plugin-dir "/Users/vdm/AI Projects/vdx/plugin" /path/to/your/project
```

Plugin loads for that session only.

### Option B — persistent install via local marketplace

Add to `~/.claude/settings.json`:

```jsonc
{
  "extraKnownMarketplaces": {
    "vdx-local": {
      "source": {
        "source": "local",
        "path": "/Users/vdm/AI Projects/vdx/plugin"
      }
    }
  }
}
```

Then in Claude Code:

```
/plugin install vdx@vdx-local --scope user
```

## What you get

After install, the following MCP tools are available in any project:

- `list_capabilities` — read the `[_.vdx]` block of `mise.toml` (or the older `[vdx]`) + tasks
- `vdx_up`, `vdx_down`, `vdx_build`, `vdx_test`, `vdx_check`, `vdx_fix` —
  lifecycle wrappers over `mise run <verb>`
- `vdx_audit` — maturity audit against the canonical rubric
  (`github.com/VoDmAl/vdx-rubric-vodmal@v1.8.0` by default)
- `vdx_record_success_path` — persist discovered commands into `mise.toml`

The `vdx-discover` skill auto-suggests itself when Claude enters a project
that has no `mise.toml` manifest.

At session start the plugin runs `vdx ai --check` and hands its answer to the
agent: the machine this session runs on, the agent here is started with
`vdx ai`, its flags come from the profile, and whether this session carries
them — with the command that fixes it when not. With vdx 0.35+ it also says
when the session runs an older Claude Code or older plugins than are installed
— a live session keeps the ones it started with — and hands the user
`/reload-plugins` or `vdx ai --restart`. Claude Code keeps that answer
in the transcript, and the machine in it is how a later `vdx ai` (0.19+) tells
whose conversation it is. Silent without a `vdx ai` profile, and with a vdx older than
0.18 (up to 0.15 `vdx ai` took an unknown flag for a launch, so the hook asks
for the version first). The `vdx-ai` skill covers the rest: where the profile
lives, `agent.when[]` for a class of projects, what to hand the user.

With vdx 0.22+ the same hook adds `vdx doctor --check`: one line per hook
that is declared but does not run here — a hook framework of this repository
that is off in this clone, or a personal hook of the profile (`git.hooks`)
missing from `~/.gitconfig` or skipped by a git older than 2.54 — with the fix
for the agent to hand the user; with vdx 0.37+, one more when the project's
Claude Code memory is not inside it (`.claude/memory/`) or the folder was
moved — the fix is `vdx doctor --fix '<project>'`, and the session keeps the old
place until it restarts. Silent when all is in order.

In a session started with `vdx ai --focused` (vdx 0.23+) the `vdx ai --check`
line says so: nothing wakes it, and it reads its inbox only when the user
asks. The `vdx-ai` skill tells the agent the same.

A focused session has a topic (vdx 0.41+): `vdx ai --focused "<topic>"`, kept
as the option `@vdx_topic` of the agent's tmux pane (of its tmux session before vdx 0.59). The `vdx ai --check`
line names it on a line of its own — kept in the transcript, it brings the
topic back with `--focused --conversation <id>` — or asks the agent to set
one from the user's first message. The plugin's `UserPromptSubmit` hook
(0.11.0, `scripts/focused-topic.sh`) brings the topic with every message of
the user's in a focused session, with what to do with a message off it: a
first line `🎯 off topic «…»` and where to put it aside — among them the line the user
pastes into a terminal, `vdx ai '<root>' --focused "<topic>"` (vdx 0.49+ opens that
session with the topic as its first prompt); edits, commits and letters off the topic
wait for the user's word. A question about the session itself (what next, whether to
wrap it up) is on the topic, and the 🎯 line answers only a message of the user's, once
per answer (0.15.6). The model judges; the hook
only reads the option. In any other session it exits at once. A topic the user gave is
their first message, and the hook says to read it as content (0.16.5).

An update of claude-code (`brew upgrade`) erases the file a live session runs on, and
macOS then refuses that session `~/Downloads` and external volumes, for minutes or until a
restart. `scripts/agent-binary.sh` (0.16.5) looks at the file of the agent's process
(`lsof`, some tens of ms): on every message of the user's, and when a call comes back with
`Operation not permitted` or `EPERM` — `PostToolUseFailure` for a call that failed,
`PostToolUse` of Bash for one whose exit code a pipe hid. The file erased, it tells the
agent the cause and the restart of this session's mode, to offer the user — `vdx ai
[--focused|--hq|--intercom] --restart '<root>'`, or, outside tmux and with a vdx older than
0.59, to exit and run `vdx ai '<root>'`. It restarts nothing itself, nor does the agent
without the user's yes; a session nobody sits at names it in its report.

In the project's HQ session (`vdx ai --hq`, vdx 0.49+) the `vdx ai --check` line says
what it is, and the `vdx-ai` skill tells the agent the same.

In the project's intercom session, started with `vdx ai --intercom` (vdx 0.36+),
the line says that letters and wakes for the project come there and nobody
sits at it, and how it ends itself: `vdx ai --close`, with `--waiting <n>`
when questions to the user are still unanswered. In a session the user started
or attached to from a terminal it says the session stays and waits for the next
wake (vdx 0.48+). The line, kept in the
transcript, is how vdx later knows the conversation is the intercom session's.

The cmux sidebar (nas-info keeps it) shows a quiet agent's state from the option
`@vdx_state` of its tmux session: `empty` — nothing typed since `/clear`, `finished` —
a wrap skill of the profile's `session.wrap_skills` ran and nothing was typed since;
unset — neither. They are the words of the `vdx ai` list and come from the same code.
With vdx 0.50+ the `vdx ai --check` of `SessionStart` sets it from the transcript — at a
start, a resume (after `vdx ai --restore` too), a `/clear` and a compact — and
`scripts/session-state.sh` (0.15.0; silent in a `claude` that another agent's shell started — 0.16.6) keeps it: `stop` runs `vdx ai --state` when a turn
ends, in the background so the turn does not wait for it; `prompt` unsets it when a
prompt goes in, and `end` when the session ends. Outside tmux it does nothing.

## Limitations

- `record-success-path.sh` only logs to `~/.cache/vdx/last-success-path.log`.
  Canonical record of the success path still goes through the
  `vdx_record_success_path` MCP tool (called by the agent, not by the hook).
- Bundled rubric in `@vodmal/vdx-cli` is a snapshot of canonical
  `vdx-rubric-vodmal@v1.8.0` at CLI release time. Newer canonical tags
  require either a CLI republish or per-project override of the rubric path.
- See open questions O26 (TOML round-trip with comments) and O27 (real
  shared-infra precheck) in `../docs/decisions.md`.
