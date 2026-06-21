#!/usr/bin/env bash
# handoff-from-codex — pull uncommitted Codex worktree changes into the current Claude worktree.
#
# Usage:
#   ./handoff-from-codex.sh           # show diff, prompt before applying
#   ./handoff-from-codex.sh --apply   # apply without prompting
#   ./handoff-from-codex.sh --list    # just list candidate Codex worktrees
#
# How it works:
#   1. Resolves the *main* repo dir for the current worktree (via `git worktree list`).
#   2. Scans ~/.codex/worktrees/*/<repo-name> for a worktree of the same repo.
#   3. If exactly one has uncommitted changes, exports its diff and applies it here.

set -euo pipefail

MODE="prompt"
case "${1:-}" in
  --apply) MODE="apply" ;;
  --list)  MODE="list"  ;;
  --help|-h)
    sed -n '2,12p' "$0"; exit 0 ;;
  "") ;;
  *) echo "Unknown arg: $1" >&2; exit 2 ;;
esac

# Find main repo dir (first row of `git worktree list`)
MAIN_REPO="$(git worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
REPO_NAME="$(basename "$MAIN_REPO")"
CODEX_ROOT="${CODEX_WORKTREES_DIR:-$HOME/.codex/worktrees}"

if [ ! -d "$CODEX_ROOT" ]; then
  echo "No Codex worktrees dir at $CODEX_ROOT" >&2
  exit 1
fi

# Collect candidates: <CODEX_ROOT>/*/<REPO_NAME> that are git worktrees of this repo
mapfile -t CANDIDATES < <(
  for d in "$CODEX_ROOT"/*/"$REPO_NAME"; do
    [ -d "$d" ] || continue
    # Confirm it's a worktree of the same repo by comparing common-dir
    common="$(git -C "$d" rev-parse --git-common-dir 2>/dev/null || true)"
    if [ -n "$common" ] && [ "$(cd "$common" && pwd)" = "$(cd "$MAIN_REPO/.git" && pwd)" ]; then
      echo "$d"
    fi
  done
)

if [ "${#CANDIDATES[@]}" -eq 0 ]; then
  echo "No Codex worktrees found for repo '$REPO_NAME' under $CODEX_ROOT"
  exit 1
fi

if [ "$MODE" = "list" ]; then
  echo "Codex worktrees for $REPO_NAME:"
  for c in "${CANDIDATES[@]}"; do
    dirty="$(git -C "$c" status --porcelain | wc -l | tr -d ' ')"
    head_commit="$(git -C "$c" rev-parse --short HEAD)"
    echo "  $c   [HEAD=$head_commit, dirty files=$dirty]"
  done
  exit 0
fi

# Pick the one with uncommitted changes; error if 0 or >1
DIRTY=()
for c in "${CANDIDATES[@]}"; do
  if [ -n "$(git -C "$c" status --porcelain)" ]; then
    DIRTY+=("$c")
  fi
done

if [ "${#DIRTY[@]}" -eq 0 ]; then
  echo "No Codex worktrees have uncommitted changes. Nothing to hand off."
  exit 0
elif [ "${#DIRTY[@]}" -gt 1 ]; then
  echo "Multiple Codex worktrees with uncommitted changes — pick one and apply manually:" >&2
  printf '  %s\n' "${DIRTY[@]}" >&2
  exit 1
fi

SRC="${DIRTY[0]}"
echo "Source: $SRC"
echo

# Show stat and full diff
git -C "$SRC" diff HEAD --stat
echo
echo "----- DIFF -----"
git -C "$SRC" diff HEAD
echo "----- END DIFF -----"
echo

if [ "$MODE" = "prompt" ]; then
  printf 'Apply this diff to the current worktree? [y/N] '
  read -r ans
  case "$ans" in
    y|Y|yes|YES) ;;
    *) echo "Aborted."; exit 0 ;;
  esac
fi

# Apply via patch file
PATCH="$(mktemp -t codex-handoff.XXXXXX.patch)"
trap 'rm -f "$PATCH"' EXIT
git -C "$SRC" diff HEAD > "$PATCH"

if [ ! -s "$PATCH" ]; then
  echo "Empty patch, nothing to do."
  exit 0
fi

git apply --check "$PATCH" 2>/dev/null || {
  echo "Patch does not apply cleanly with --check. Trying 3-way merge..." >&2
  git apply --3way "$PATCH"
  echo "Applied with 3-way merge. Resolve any conflicts before continuing."
  exit 0
}

git apply "$PATCH"
echo "Applied $(git diff HEAD --stat | tail -1)"

# Also seed .env.local from the main repo (or Codex worktree) if missing here.
# Secrets aren't in git, so a fresh worktree has no API keys until copied.
copy_env_local() {
  local dest_dir="$1"
  local dest="$dest_dir/.env.local"
  if [ -e "$dest" ]; then return 0; fi
  for src in "$MAIN_REPO/.env.local" "$SRC/.env.local"; do
    if [ -f "$src" ]; then
      cp "$src" "$dest" && echo "Seeded .env.local from $src" && return 0
    fi
  done
  echo "Note: no .env.local found in main repo or Codex worktree — API keys not seeded."
}
copy_env_local "$(pwd)"
