#!/usr/bin/env bash
# handoff-to-codex — push current Claude branch and check it out in the Codex worktree.
#
# Usage:
#   ./handoff-to-codex.sh            # commit + push + switch Codex over (prompts before discarding Codex's dirty files)
#   ./handoff-to-codex.sh --yes      # don't prompt, just do it
#   ./handoff-to-codex.sh --no-push  # skip push (use only if Codex shares the same .git, which it does locally)
#
# What it does:
#   1. If there are uncommitted changes here, commits them as "wip".
#   2. Pushes the current branch to origin (unless --no-push).
#   3. Finds the matching Codex worktree (~/.codex/worktrees/*/<repo-name>).
#   4. Discards any leftover dirty files in Codex's worktree.
#   5. Fetches + checks out the current branch in Codex.

set -euo pipefail

YES=0
PUSH=1
for arg in "$@"; do
  case "$arg" in
    --yes|-y) YES=1 ;;
    --no-push) PUSH=0 ;;
    --help|-h) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown arg: $arg" >&2; exit 2 ;;
  esac
done

confirm() {
  [ "$YES" = "1" ] && return 0
  printf '%s [y/N] ' "$1"
  read -r ans
  case "$ans" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

# 1. Determine current branch
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" = "HEAD" ]; then
  echo "You're on a detached HEAD here. Create a branch first: git switch -c handoff-wip" >&2
  exit 1
fi
echo "Branch: $BRANCH"

# 2. Auto-commit if dirty
if [ -n "$(git status --porcelain)" ]; then
  echo "Uncommitted changes detected."
  git status -s
  if confirm "Commit them as 'wip' and continue?"; then
    git add -A
    git commit -m "wip"
  else
    echo "Aborted."; exit 0
  fi
else
  echo "Working tree clean."
fi

# 3. Push (unless --no-push)
if [ "$PUSH" = "1" ]; then
  echo "Pushing $BRANCH to origin..."
  git push -u origin "$BRANCH"
else
  echo "Skipping push (--no-push)."
fi

# 4. Locate Codex worktree
MAIN_REPO="$(git worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
REPO_NAME="$(basename "$MAIN_REPO")"
CODEX_ROOT="${CODEX_WORKTREES_DIR:-$HOME/.codex/worktrees}"

CODEX_WT=""
for d in "$CODEX_ROOT"/*/"$REPO_NAME"; do
  [ -d "$d" ] || continue
  common="$(git -C "$d" rev-parse --git-common-dir 2>/dev/null || true)"
  if [ -n "$common" ] && [ "$(cd "$common" && pwd)" = "$(cd "$MAIN_REPO/.git" && pwd)" ]; then
    CODEX_WT="$d"; break
  fi
done

if [ -z "$CODEX_WT" ]; then
  echo "No Codex worktree found under $CODEX_ROOT/*/$REPO_NAME — pushed branch only." >&2
  exit 0
fi
echo "Codex worktree: $CODEX_WT"

# 5. Discard Codex's dirty files (with prompt), then checkout
if [ -n "$(git -C "$CODEX_WT" status --porcelain)" ]; then
  echo "Codex worktree has dirty files:"
  git -C "$CODEX_WT" status -s
  if ! confirm "Discard them?"; then
    echo "Aborted. Codex worktree left untouched."; exit 0
  fi
  git -C "$CODEX_WT" restore .
  git -C "$CODEX_WT" clean -fd
fi

git -C "$CODEX_WT" fetch origin "$BRANCH" 2>/dev/null || git -C "$CODEX_WT" fetch
# Detach HEAD at the branch tip rather than claiming the branch — otherwise git
# refuses ("already used by worktree") when this Claude session already has the
# branch checked out. Codex was on a detached HEAD before this handoff anyway,
# so this matches the existing shape.
git -C "$CODEX_WT" checkout --detach "origin/$BRANCH"

# Seed .env.local in the Codex worktree if missing. Secrets aren't in git,
# so a fresh worktree has no API keys.
if [ ! -e "$CODEX_WT/.env.local" ]; then
  for src in "$(pwd)/.env.local" "$MAIN_REPO/.env.local"; do
    if [ -f "$src" ]; then
      cp "$src" "$CODEX_WT/.env.local" && echo "Seeded .env.local in Codex worktree from $src" && break
    fi
  done
fi

echo
echo "Done. Codex worktree is now on '$BRANCH' at $(git -C "$CODEX_WT" rev-parse --short HEAD)."
