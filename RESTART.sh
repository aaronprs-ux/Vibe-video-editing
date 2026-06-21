#!/bin/bash
cd "$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
chmod +x "START.sh" 2>/dev/null || true
nohup bash "START.sh" >/tmp/vibecut-restart.log 2>&1 &
exit 0
