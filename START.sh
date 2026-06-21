#!/bin/bash

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m'

# Move to the folder this script lives in (works from Finder double-click too)
cd "$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

# Self-heal: make sure launcher scripts are executable on this machine
# (GitHub ZIP downloads strip the +x bit, which makes Finder open them in TextEdit)
chmod +x "START.sh" "RESTART.sh" "INSTALL.sh" "Start Vibe.command" "setup-python-tracker.sh" 2>/dev/null || true

echo ""
echo -e "${BLUE}${BOLD}"
echo "  ==================================================="
echo "       VibeCut AI - Starting Application..."
echo "  ==================================================="
echo -e "${NC}"
echo ""

# ------------------------------------------------------------------
# Kill any previous instance still running on our ports
# ------------------------------------------------------------------
free_port() {
    local PORT=$1
    local PIDS
    PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null)
    if [ -n "$PIDS" ]; then
        echo -e "${YELLOW}Closing previous instance on port $PORT (PID: $PIDS)...${NC}"
        kill $PIDS 2>/dev/null
        sleep 1
        # Force-kill anything still holding the port
        PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null)
        if [ -n "$PIDS" ]; then
            kill -9 $PIDS 2>/dev/null
            sleep 1
        fi
    fi
}

free_port 3000   # Vite frontend
free_port 3001   # Express backend
# Clean up orphaned trackers from a previous run
pkill -f vibecut-tracker 2>/dev/null || true

# ------------------------------------------------------------------
# First-run install
# ------------------------------------------------------------------
if [ ! -d "node_modules" ]; then
    echo "First time running? Setting things up for you..."
    echo ""
    bash INSTALL.sh
    echo ""
fi

# ------------------------------------------------------------------
# Auto-update from GitHub — always end up on the latest 'main'.
# Robust: stashes any stray local edits, switches to main, and hard-syncs to the
# GitHub version so a stale branch or dirty working tree can never block updates.
# Your gitignored files (.env.local with API keys, downloaded videos) are NEVER
# touched — git stash and reset only affect files that git tracks.
# ------------------------------------------------------------------
UPDATE_BRANCH="main"
if command -v git &> /dev/null && git rev-parse --git-dir &> /dev/null; then
    echo -e "${YELLOW}Checking for updates...${NC}"
    OLD_PKG_HASH=$(md5sum package.json 2>/dev/null || md5 -q package.json 2>/dev/null || echo "")

    git fetch origin --quiet 2>/dev/null

    # Set aside any local changes to TRACKED files so the update can't fail or lose work.
    if [ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
        echo -e "${YELLOW}Setting your local edits aside (recover later with 'git stash list')...${NC}"
        git stash push -m "vibecut-auto-$(date +%s)" 2>/dev/null || true
    fi

    # Make sure we're on the update branch.
    if [ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" != "$UPDATE_BRANCH" ]; then
        git checkout "$UPDATE_BRANCH" 2>/dev/null || git checkout -B "$UPDATE_BRANCH" "origin/$UPDATE_BRANCH" 2>/dev/null
    fi

    # Try a clean fast-forward first; if the branch diverged, hard-sync to GitHub.
    if git pull --ff-only origin "$UPDATE_BRANCH" 2>&1; then
        echo -e "${GREEN}Up to date!${NC}"
    else
        echo -e "${YELLOW}Syncing to the latest version...${NC}"
        git reset --hard "origin/$UPDATE_BRANCH" 2>/dev/null
        echo -e "${GREEN}Up to date!${NC}"
    fi

    NEW_PKG_HASH=$(md5sum package.json 2>/dev/null || md5 -q package.json 2>/dev/null || echo "")
    if [ "$OLD_PKG_HASH" != "$NEW_PKG_HASH" ]; then
        echo -e "${YELLOW}Dependencies changed — running npm install...${NC}"
        npm install
    fi
    echo ""
fi

# ------------------------------------------------------------------
# Optional: install the Codex CLI so the "Local: Codex" model works
# (uses the user's own ChatGPT login — no API key). Best-effort, never blocks.
#
# Installed PROJECT-LOCALLY (into node_modules) — NOT globally — because a global
# install needs sudo on macOS (EACCES on /usr/local/lib). Local install needs no
# permissions. The backend looks for node_modules/.bin/codex first.
# Sign-in is a separate one-time step the app prompts for inside the UI.
# ------------------------------------------------------------------
if [ ! -x "node_modules/.bin/codex" ] && ! command -v codex &> /dev/null; then
    echo -e "${YELLOW}Installing local AI helper (Codex CLI)… one-time, optional.${NC}"
    npm install @openai/codex --no-save --no-audit --no-fund >/dev/null 2>&1 \
        && echo -e "${GREEN}Codex CLI installed. (Connect your ChatGPT account in the app when you pick 'Local: Codex'.)${NC}" \
        || echo -e "${YELLOW}(Couldn't install Codex automatically — you can still use API keys or copy-paste.)${NC}"
    echo ""
fi

# ------------------------------------------------------------------
# Cleanup on exit
# ------------------------------------------------------------------
cleanup() {
    echo ""
    echo "Shutting down VibeCut AI..."
    [ -n "$BACKEND_PID" ] && kill $BACKEND_PID 2>/dev/null
    [ -n "$VITE_PID" ]    && kill $VITE_PID 2>/dev/null
    pkill -f vibecut-tracker 2>/dev/null || true
    # Make sure the ports are freed even if the children spawned grandchildren
    free_port 3000
    free_port 3001
    echo "Goodbye!"
    exit 0
}
trap cleanup INT TERM EXIT

# ------------------------------------------------------------------
# Start backend
# ------------------------------------------------------------------
echo "Starting backend server..."
node server/server.cjs &
BACKEND_PID=$!

# ------------------------------------------------------------------
# Start frontend (Vite) in background so we can wait for it to be ready
# ------------------------------------------------------------------
echo "Starting frontend..."
npx vite &
VITE_PID=$!

# ------------------------------------------------------------------
# Wait until Vite actually serves the page before opening the browser
# ------------------------------------------------------------------
echo -n "Waiting for app to be ready"
READY=false
for i in $(seq 1 60); do
    if curl -sf -o /dev/null --max-time 1 http://localhost:3000 2>/dev/null; then
        READY=true
        break
    fi
    echo -n "."
    sleep 1
done
echo ""

if [ "$READY" = true ]; then
    echo -e "${GREEN}${BOLD}"
    echo "  ==================================================="
    echo ""
    echo "   Your app is ready! Opening browser..."
    echo ""
    echo "   If it doesn't open, go to:"
    echo "   http://localhost:3000"
    echo ""
    echo "   TO STOP: Press Ctrl+C, or just close this window"
    echo ""
    echo "  ==================================================="
    echo -e "${NC}"

    if command -v open &> /dev/null; then
        open http://localhost:3000
    elif command -v xdg-open &> /dev/null; then
        xdg-open http://localhost:3000
    fi
else
    echo -e "${RED}App did not start within 60 seconds. Check the messages above for errors.${NC}"
fi

# Keep script alive while Vite runs; cleanup trap handles shutdown
wait $VITE_PID
