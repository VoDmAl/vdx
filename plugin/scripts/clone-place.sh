#!/bin/sh
# PreToolUse on Bash: a `git clone` past the shelf and the desk is refused before it runs, with the command that
# puts the clone in its place (clone-onto-shelf DL #5). What to refuse is decided by the installed vdx
# (`vdx clone --hook`), so a vdx that does not know `vdx clone` yet, or a profile without a shelf, says nothing here
# and the command runs. Never fails: a hook's error must not stop a command.
#
# The same call answers for `git worktree prune` and `remove` (vdx 0.88+; an older one says nothing): the record of a
# worktree in .git is shared by the machines, and its files in .claude/worktrees are on one of them.

[ -t 0 ] && exit 0
input=$(cat)
# Every Bash call comes here: no process but `cat` is started for one that names neither.
case "$input" in
  *git*"clone "* | *gh*"clone "* | *git*"worktree prune"* | *git*"worktree remove"*) ;;
  *) exit 0 ;;
esac
command -v vdx >/dev/null 2>&1 || exit 0
answer=$(printf '%s' "$input" | vdx clone --hook 2>/dev/null)
case "$answer" in
  '{'*) printf '%s\n' "$answer" ;;
esac
exit 0
