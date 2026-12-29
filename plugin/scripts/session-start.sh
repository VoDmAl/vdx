#!/bin/sh
# SessionStart: tells the agent how it is launched in this project — `vdx ai`
# and the profile — and whether this session carries the profile's flags
# (`vdx ai --check`; with 0.35 also whether it runs the installed Claude Code
# and plugins; with 0.46 it keeps a record of the tmux pane, for a restore after
# tmux falls); then which hooks are declared but do not run here — in this
# clone, or the profile's personal hooks on this machine (`vdx doctor --check`); and, with 0.76, whether the
# project is below the standard of its class or a new one without a manifest (`vdx audit --check`). Silent when
# vdx is missing or too old, and when there is nothing to say.

command -v vdx >/dev/null 2>&1 || exit 0

# `ai --check` arrives in 0.18. Up to 0.15 `vdx ai` dropped unknown flags, so
# `vdx ai --check` there would start an agent: ask for the version first.
# (Before 0.13.1 `vdx --version` fails, and that is "too old" as well.)
version=$(vdx --version 2>/dev/null) || exit 0
at_least() { printf '%s\n' "$version" | awk -F. -v m="$1" '{ exit !($1 > 0 || $2 >= m) }'; }
at_least 18 || exit 0

project="${CLAUDE_PROJECT_DIR:-$PWD}"

# The hook's input names the conversation that starts (session_id): vdx keeps it in
# its record of this tmux pane, for `vdx ai --restore` after tmux falls (0.46). An
# older vdx takes no other flag with --check. After a compact the input names the
# model as well: an HQ session on one the profile sets no auto-compact window for
# is told so (0.88); at another start vdx reads the model in the conversation.
conversation=""
model=""
if at_least 46 && [ ! -t 0 ]; then
  named=$(node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    try {
      const { session_id: id, model } = JSON.parse(s);
      if (/^[0-9a-f-]{36}$/i.test(id)) process.stdout.write(id);
      if (/^[\w.[\]-]+$/.test(model ?? "")) process.stdout.write(" " + model);
    } catch {}
  })' 2>/dev/null)
  conversation=${named%% *}
  case "$named" in *' '*) at_least 88 && model=${named#* } ;; esac
fi

# Exit 3 means drift; the text is wanted either way.
set -- "$project"
[ -n "$conversation" ] && set -- "$@" --conversation "$conversation"
[ -n "$model" ] && set -- "$@" --model "$model"
context=$(vdx ai --check "$@" 2>/dev/null)

# `doctor --check` arrives in 0.22; an older doctor would print its whole report.
if at_least 22; then
  hooks=$(vdx doctor --check "$project" 2>/dev/null)
  if [ -n "$hooks" ]; then
    context="${context:+$context
}$hooks"
  fi
fi

# `audit --check` arrives in 0.76: one line when the project's class (kind in the
# manifest) is below its standard, or when a young repository has no vdx manifest —
# the agent of a new project learns the standard from audit, not from an example
# (docs/new-project-standard.md). An older audit would print its whole report.
if at_least 76; then
  standard=$(vdx audit --check "$project" 2>/dev/null)
  if [ -n "$standard" ]; then
    context="${context:+$context
}$standard"
  fi
fi
[ -n "$context" ] || exit 0

# Plain stdout is not shown to the agent; additionalContext is.
node -e 'process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: process.argv[1] } }))' "$context"
