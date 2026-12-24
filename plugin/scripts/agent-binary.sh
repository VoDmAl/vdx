#!/bin/sh
# The agent runs on a Claude Code file that an update erased (agent-binary-replaced). `brew upgrade
# claude-code@latest` renames the old version's folder to `<version>.upgrading` and erases it; a live agent
# goes on without its file, macOS then cannot tell whose request it gets, and ~/Downloads and external
# volumes answer EPERM — at any moment, for minutes or until a restart. By its argument:
#   prompt — UserPromptSubmit: say it before anything fails;
#   tool   — PostToolUse (Bash) and PostToolUseFailure: only when the call's result holds the refusal. A call
#            that fails comes only to PostToolUseFailure; one whose exit code a pipe hid, to PostToolUse.
# The file is there: silent. It never restarts anything: it hands the agent the line for the user's yes.

event=${1:-}
case "$event" in
  prompt) input="" ;;
  tool)
    [ -t 0 ] && exit 0
    input=$(cat)
    # Every Bash call comes here: no process is started for one that names no refusal.
    case "$input" in
      *"peration not permitted"* | *EPERM*) ;;
      *) exit 0 ;;
    esac
    ;;
  *) exit 0 ;;
esac

# The agent: the nearest ancestor named claude.
agent=""
pid=$PPID
hops=0
while [ "${pid:-0}" -gt 1 ] && [ "$hops" -lt 10 ]; do
  line=$(ps -o ppid= -o comm= -p "$pid" 2>/dev/null) || break
  read -r parent name <<EOF
$line
EOF
  if [ "${name##*/}" = claude ]; then
    agent=$pid
    break
  fi
  pid=$parent
  hops=$((hops + 1))
done
[ -n "$agent" ] || exit 0

# The file the process runs, not the path it was started by: that one is a link, and leads to the new version
# (DL #2). -b -w: lsof asks nothing of the mounted volumes, where a dead one would hold it.
if [ -L "/proc/$agent/exe" ]; then
  image=$(readlink "/proc/$agent/exe" 2>/dev/null)
  image=${image% (deleted)}
else
  image=$(PATH="$PATH:/usr/sbin" lsof -b -w -a -p "$agent" -d txt -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)
fi
[ -n "$image" ] || exit 0
[ -e "$image" ] && exit 0

project="${CLAUDE_PROJECT_DIR:-$PWD}"
root="'$(printf '%s' "$project" | sed "s/'/'\\\\''/g")'"
mode=""
[ "${VDX_INTERCOM:-}" = 1 ] && mode=" --intercom"
[ "${VDX_HQ:-}" = 1 ] && mode=" --hq"
[ "${VDX_FOCUSED:-}" = 1 ] && mode=" --focused"

# From 0.59 `--restart` run in a session is about that session, and a focused one keeps its conversation.
restarts=""
if [ -n "${TMUX:-}" ] && command -v vdx >/dev/null 2>&1; then
  vdx --version 2>/dev/null | awk -F. '{ exit !($1 > 0 || $2 >= 59) }' && restarts=1
fi
if [ -n "$restarts" ]; then
  fix="on their yes run \`vdx ai$mode --restart $root\` as the last thing of your turn: it stops this session and starts it again on the installed file"
  if [ "$mode" = " --intercom" ]; then
    fix="$fix, in a new conversation — write down first what lives only in this one"
  else
    fix="$fix, in the same conversation"
  fi
else
  fix="the user exits this session and runs \`vdx ai $root\`, which goes on with the conversation"
fi
offer="offer the user a restart, once: $fix. Never restart without that yes; after a no, do not offer again. If nobody sits at this session (a letter or an agent started it), name it in what you report instead."

# Plain stdout is not shown to the agent; additionalContext is. For a tool the refusal is looked for in the
# call's result: the words in its command (a grep for them) are none.
printf '%s' "$input" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const [image, offer] = process.argv.slice(1);
  const gone = `an update of claude-code erased the file this session runs on (${image})`;
  let hookEventName = "UserPromptSubmit";
  let text = `vdx: ${gone}. Until a restart, ~/Downloads and external volumes may answer «Operation not permitted» at any moment. At the end of your answer ${offer}`;
  if (s) {
    let call;
    try { call = JSON.parse(s); } catch { return; }
    const result = call.error ?? call.tool_response ?? "";
    if (!/operation not permitted|\bEPERM\b/i.test(typeof result === "string" ? result : JSON.stringify(result))) return;
    hookEventName = call.hook_event_name;
    text = `vdx: this «Operation not permitted» most likely comes from the session itself: ${gone}, and macOS no longer knows whose request it is. Its rights are not lost: do not send the user to System Settings, nor ask them to copy files by hand. The refusal may pass by itself in minutes. Tell the user the cause and ${offer}`;
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
});
' "$image" "$offer"
