#!/bin/bash
# Idempotent Python tracker setup.
#
# Safe to call on every launch — exits in milliseconds if deps already work.
# Creates a project-local .venv (PEP 668-safe on macOS) and pip-installs
# mediapipe / opencv / numpy. The Express backend's binpath.cjs prefers
# .venv/bin/python over system Python automatically.

set -u
cd "$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

VENV_PY=".venv/bin/python"

# Quick exit: venv already has working deps. This is the hot path on every launch.
if [ -x "$VENV_PY" ] && "$VENV_PY" -c "import mediapipe, cv2, numpy" 2>/dev/null; then
    exit 0
fi

# Locate a system Python 3 to bootstrap the venv from.
if command -v python3 &> /dev/null; then
    SYS_PYTHON=python3
elif command -v python &> /dev/null; then
    SYS_PYTHON=python
else
    # No Python at all. Silent skip — app falls back to browser tracking.
    exit 0
fi

YELLOW='\033[1;33m'
GREEN='\033[0;32m'
NC='\033[0m'

echo ""
echo -e "${YELLOW}Setting up AI person-tracker (one-time, ~1-2 minutes)...${NC}"

# Create venv if missing.
if [ ! -d ".venv" ]; then
    if ! "$SYS_PYTHON" -m venv .venv 2>/dev/null; then
        echo -e "${YELLOW}Could not create Python virtual environment. The app will use browser-based tracking instead.${NC}"
        exit 0
    fi
fi

if [ ! -x "$VENV_PY" ]; then
    # venv directory exists but python isn't there — broken; skip.
    exit 0
fi

# Re-check inside venv (cheap) before installing.
if "$VENV_PY" -c "import mediapipe, cv2, numpy" 2>/dev/null; then
    exit 0
fi

echo "Installing tracking libraries (mediapipe, opencv, numpy)..."
"$VENV_PY" -m pip install --upgrade pip 2>&1 | tail -n 3 || true

# Show real errors instead of swallowing them — surfaces e.g. "Python 3.13 not
# yet supported by mediapipe" so the user knows what's wrong.
if "$VENV_PY" -m pip install mediapipe opencv-python-headless numpy 2>&1 | tail -n 15; then
    if "$VENV_PY" -c "import mediapipe, cv2, numpy" 2>/dev/null; then
        echo -e "${GREEN}AI person-tracker ready!${NC}"
        exit 0
    fi
fi

echo -e "${YELLOW}AI person-tracker could not be set up. The app will use browser-based tracking instead."
echo "(This is usually a Python-version mismatch — mediapipe currently supports Python 3.9-3.12.)"
echo -e "${NC}"
exit 0
