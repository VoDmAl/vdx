---
name: vdx-ai
description: How the agent in a project is launched — `vdx ai` and the personal profile, never a `claude --<flag>` command typed by hand. Use when a README, a letter or a person says to start or restart the agent with some flag; when a project needs a flag for its sessions (a channel, a permission mode); when the session-start line from vdx reports that this session lacks the profile's flags; or when asked how sessions here are started.
---

# vdx ai — how the agent here is launched

`vdx ai [path]` starts the agent in a project, or attaches to the one already
running there. Which agent, with which flags, and whether inside tmux comes
from a personal profile, not from a command anyone types:

- the profile: `$VDX_ENVIRONMENT`, else `~/.vdx-environment.yaml` (often a
  symlink into a personal set repo, such as `vdx-rubric-vodmal`);
- `agent.args` — flags for every project;
- `agent.when[]` — flags for a class of projects: a rubric predicate over the
  project's files (`config_value`, `has_file`, …) and the `args` it adds,
  plus `confirm` for a prompt the flag causes; `wakes: true` marks a rule
  that is there to wake the agent (a channel flag); `session: hq` (or
  `intercom`, `focused`; vdx 0.67+) — a rule only for that kind of session,
  such as Claude Code settings for the HQ session alone (`--settings '<json>'`);
- `resume_args` — continue the last conversation on every start except `--new`,
  `--focused`, `--intercom` and `--hq`;
- `intercom_args`, `hq_args` — what the project's intercom session and HQ session
  start with (the first prompt of a new conversation), right after the command.
  For Claude Code vdx picks which one: the session-start line opens with the
  machine this session runs on (``vdx ai: this machine is `lft` ``), and that
  line, kept in the transcript, tells later starts whose conversation it is.
  Another machine's conversation is continued on that machine.
- `session.machines` — the machines a project's agent may run on; before a
  start vdx asks the others over ssh what runs there. A new conversation while
  an agent of the project runs on one of them starts only after a yes — not
  for their HQ or intercom session (vdx 0.79+), never for `--new` (vdx 0.80+),
  and for `--focused "<topic>"` only when one there is on alike work (vdx 0.79+).

Format: `docs/specs/environment-format.md` in the vdx repository.

## What to hand the user

- **To start or fix a session: `vdx ai`, not `claude --<flag>`.** When a
  README or a letter says "start the session with `--some-flag`", the flag
  belongs in the profile; the user runs `vdx ai`.
- **A flag a class of projects needs is a condition in the profile.** Propose
  an `agent.when[]` rule with the predicate that tells those projects apart
  (for example `has_file: {path: signals/sources.yaml}`),
  not an instruction to remember. Editing the profile is the user's call — it
  is personal and may live in another repository.
- **This session lacks the profile's flags** (the session-start line says ✗):
  hand the user the command it names. In tmux that is `vdx ai --restart <root>`
  — **do not run it yourself** without the user's yes: it stops the session you are in, then resumes
  the conversation. Outside tmux vdx cannot reach the session: the user exits
  it and runs `vdx ai <root>`.
- **A session nobody should wake: `vdx ai --focused`.** The agent, its hooks
  and MCP servers get `VDX_FOCUSED=1`, and the profile's `wakes` rules are
  left out. From vdx 0.25 it is a new conversation, next to the project's
  running agent; back to it: `vdx ai --focused --conversation <id>`. When the session-start line says **this session is focused**:
  work on what the user gave you; do not read the inbox or follow a wake
  pointer unless the user asks.
- **A focused session's topic** (vdx 0.41+, plugin 0.11+): `vdx ai --focused
  "<topic>"`; without one, a terminal asks, and Enter leaves it to you. It
  lives in the agent's tmux pane (`@vdx_topic`), and the plugin brings it
  with every message of the user's (`vdx ai: the topic of this focused
  session is «…»`). A message off it: the first line of your answer says so
  (`🎯 off topic «…»`, in the user's language) and offers where to put it
  aside; a short answer goes at once, edits, commits and letters off the
  topic wait for the user's "here". No topic yet: take it from the user's
  first message — or the active crystal's name, if the message is about its
  work — as a title of a few words, the subject, not the user's sentence or an
  instruction (other agents compare it to route letters), and set it yourself: `vdx ai '<root>' --focused "<topic>"` run in
  your own focused session changes its topic and starts nothing (in a
  session that is not focused it is refused). The same when the user names
  another topic. A topic the user gave is their first message, not only a
  title: read it as content. When it names an event and their next message
  says the event took place, the outcome is the one the topic names — write it
  down so and say in one line how you read it; ask only when the two contradict.
- **A new topic for a session of its own** (vdx 0.49+): hand the user
  `vdx ai '<root>' --focused "<topic>"`, the topic filled in, to paste into a
  terminal: the new session opens with the topic as its first prompt. Do not
  run it yourself: in a focused session it changes your own topic, in another
  it is refused. What the new session should do goes apart from the topic, in
  `--prompt "<what to do>"` (vdx 0.60+): the topic stays a few words of the
  subject, and the prompt is its first message.
- **A letter for a project, and nobody to wake there: its intercom session.**
  `vdx ai --intercom --detach <project root>` (vdx 0.36+) starts it on this
  machine — `VDX_INTERCOM=1`, a new conversation in a tmux session of its own
  (`<name>-intercom`) that opens with the profile's `agent.intercom_args`. One per
  project and machine: when one runs, the command says so and starts nothing.
  This one you run yourself — it touches no session anyone sits at. Over the
  machine's limit (vdx 0.63+) it says `⏸ queued: … place N` and exits 5: not a
  failure — the letter waits in the inbox and vdx starts the session when one
  closes; do not run it again.
- **The project's HQ session: `vdx ai --hq`** (vdx 0.49+), for what comes from
  outside. `VDX_HQ=1`, a new conversation in a tmux session of its own
  (`<name>-hq`) that opens with the profile's `agent.hq_args`; one per project and
  machine. The user sits at it and keeps it running: hand them the command, do
  not start it for them. In a hand — a project whose HQ is another one, as
  `echelon hq <root>` says — `--hq` (vdx 0.66+) asks to open the HQ's session
  instead, and without a terminal refuses, exit 2, with the line for it: hand
  the user that line, not `--hq` here. When the session-start line says this is the HQ
  session: `vdx ai --close` is not for it, and a topic that is not its work goes
  to a session of its own, by the line above.
- **When the session-start line says this is the project's intercom session:**
  nobody sits at it. When a check of the inbox shows nothing left to take, end
  it yourself — say what was done first, then `vdx ai --close` (the pane goes
  2 s later); with questions to the user still unanswered,
  `vdx ai --close --waiting <n>`. If the line says the user started this one and
  it stays, say what was done and wait for the next wake: `--close` there only
  moves the number.
- **A focused session started for a step** (an HQ's or an agent's
  `--focused "<step>" --detach`, vdx 0.56+; from 0.60 the step's instructions go
  in `--prompt`, the topic is the step's name) does not close itself: when its
  work is done, or a question waits for an answer, say so and stay. The user sees
  the session among their tabs, answers in it and closes it (their word,
  2026-12-24). Starting a step, do not ask it to close itself. `vdx ai --close`
  there is for the user's own word to close this session; one they started,
  joined from a terminal or wrote in (vdx 0.86+) stays even then — `--close`
  says so. In a session that is neither focused nor intercom it is refused.
- **Exit 4 when you start such a session, with a list of focused sessions**
  (vdx 0.89+): others of the project are at work, here or on another machine,
  and nothing started. Read their topics — two sessions on one work write over
  each other's edits. One of them has this work: send it there and start none.
  None has: run the line vdx printed last, the same start with `--beside`. Do
  not put `--beside` into a start before you have read the list, nor `--yes`
  in its place.
- **«Operation not permitted» on `~/Downloads` or an external volume, in a
  session that read them before:** most often an update of claude-code erased the
  file this session runs on, not lost rights. The plugin's hook (0.16.5+) checks
  it on each message of the user's and on such a refusal, and gives the restart
  line for this session's mode: offer it to the user and run it only on their yes,
  as the last thing of the turn — it stops the session. Do not send them to
  System Settings. No line from the hook — the file is there, look for another cause.

- **Worktrees of `.claude/worktrees`** (`claude --worktree`, a subagent's
  `isolation: worktree`): their files stay on the machine they were made on;
  `.git` goes to every machine, with their records and commits. So `git worktree
  list` shows a tree that is not here, and `prunable` may mean «on the other
  machine». Work in one goes on on its machine; on another, from its commits in
  a new worktree with another name — commit before switching. Do not run `git
  worktree prune`: from vdx 0.88 (plugin 0.16.8+) the hook refuses the `prune`
  and `remove` that would delete the record of a tree living elsewhere, and says
  where it is. A second copy of a tree here goes by deleting its folder, after
  a look at what is not committed in it.

## Commands

| Command | What it does |
|---|---|
| `vdx ai [path]` | start the agent, or attach to the running one; when the choice is not plain (vdx 0.44+) — one list of the agents on every machine and the conversations nobody runs, with their state; Enter never takes one a terminal at the user's seat shows |
| `vdx ai --list [path]` | that list, printed: what runs on every machine and what can be continued; asks nothing, starts nothing (vdx 0.44+) — the answer to «what runs of this project?». A `✅ finished` row is not a place for new work: never hand the user a `--conversation` line of a finished conversation — new work on its topic is a new session, `vdx ai [path] --focused "<its topic>"`, and vdx 0.86+ prints that line under the row itself (the conversation's own line: `resume_command` of `--list --json`); beside 🎯, a focused session's topic, the words a letter to it goes by (vdx 0.87+). A `note` names what the list could not read: then an empty list does not mean nobody runs — say so, do not start a second session on it (vdx 0.88+; `notRead` and `silent` in `--json`) |
| `vdx ai --find "<phrase>" [path]` | the conversations whose replies (the user's and the agent's, as the screen showed them) have the phrase, with the text around it and, without a terminal, the command that continues each on its machine (vdx 0.45+) — the answer to «which conversation was about X?»; the user can type `/<phrase>` at the list too |
| `vdx ai --tab` | for the shell of a cmux tab after cmux restarted (the station's zsh runs it): back into the session the tab showed, here or on another machine (vdx 0.53+); not a command to hand the user |
| `vdx ai --restore [--forget] [--dry-run]` | after a fall of tmux, cmux or the machine (a crash, a kill-server, a reboot): every agent the tmux server took down on this machine, of every project, back in its tmux session, conversation, mode and topic; nothing attaches (vdx 0.46+). From vdx 0.59 also the profile's other machines over ssh, then the cmux tabs here that lost their sessions — only when run in a cmux tab outside tmux (cmux takes it only from its own tabs); from your session (tmux) it names the tabs and where to run it, so hand the user `vdx ai --restore` for a cmux tab. An intercom session comes back only when the user started or attached to it, and stays (vdx 0.52+). It starts agents nobody sits at, as `--intercom --detach` does: run `--dry-run` first and name what it will start; a plain `vdx ai` in a terminal offers the same as `r`. `--restore --forget` (vdx 0.55+) starts none and drops their records, naming each with whether work was in it — for agents the user does not want back; a conversation with work stays, to continue by its id |
| `vdx ai --dry-run [path]` | the plan (agent, flags, matched conditions) and the project's running agents; starts nothing — safe to run |
| `vdx ai --check [path]` | this session against the profile, and against the installed Claude Code and plugins; what the session-start hook prints |
| `vdx ai --restart [path]` | restart the running agent in its tmux pane with the profile's flags; run inside an agent's session (`!` at its prompt) it restarts that session (vdx 0.52.1+) — a focused one only with `--focused`, which keeps the conversation it is in (vdx 0.59+; `--new` with it starts a new one) |
| `vdx ai --new [path]` | a new conversation instead of continuing the last one; from vdx 0.25 next to a running agent, which runs on |
| `vdx ai --focused [path]` | a session nothing wakes (vdx 0.23+); from 0.25 a new conversation, as `--new`; a running agent keeps its mode until `--restart` |
| `vdx ai [path] --focused "<topic>"` | the same, with its topic (vdx 0.41+), which opens a new conversation as its first prompt (vdx 0.49+); run inside the focused session by its agent — a new topic, nothing started. A topic that is not the same letter for letter is a search (vdx 0.58+): at a terminal the focused sessions on a topic sharing words with it are rows, a number attaches, Enter starts a new one |
| `vdx ai --intercom [--detach] [path]` | the project's intercom session (vdx 0.36+): letters and wakes go there; every other start leaves it alone |
| `vdx ai --hq [path]` | the project's HQ session (vdx 0.49+): what comes from outside goes there; `--hq` only narrows the choice — on a plain start's list it is a row whose number attaches to it as it is (vdx 0.52+), Enter and a start without a terminal leave it alone; `--restore` brings it back, `--restart` keeps its conversation, `--new` with it starts a new one; `--conversation <id>` while it runs here in another one opens that conversation next to it as a plain session, the HQ session stays (vdx 0.78+); in a hand (vdx 0.66+) it asks to open the HQ's instead |
| `vdx ai … --no-input` | no question put, as without a terminal (vdx 0.58+): the safe way, or a refusal naming what would do it — use it when you start a session yourself; `-y`/`--yes` is the user's: vdx answers every question itself (y, Enter) and says so |
| `vdx ai --close [--waiting <n>]` | inside the intercom session or a focused one (vdx 0.56+; a step's only on the user's word): it ends itself (one the user started, attached to from a terminal or wrote in stays, only the number changes); n — questions to the user still unanswered |
| `vdx ai --conversation <id> [path]` | continue this Claude Code conversation: attach to the agent in it, or start one next to the running ones (`vdx ai@<host> … --conversation <id>` — on the machine it belongs to) |
| `vdx ai@<host> [path]` | the same on another machine over ssh |
| `vdx ai --help` | flags and exit codes |

Exit codes: 0 — the agent runs per the profile; 2 — profile or usage error;
3 — the running agent lacks profile flags, or is not focused under `--focused --conversation`;
4 — the start was not confirmed.
