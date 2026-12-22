#!/bin/sh
# Runs the gate version from origin/main, never the copy on the agent's branch.
set -eu
mode=$1
cd "$(git rev-parse --show-toplevel)"
if [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 22 ]; then
  sh .islo/game-dev/components/patch-bay/install >&2
fi
[ -d node_modules/ws ] || npm ci --ignore-scripts >&2
gate=$(mktemp /tmp/gate-XXXXXX.mjs)
git show origin/main:factory/gate.mjs > "$gate"
node "$gate" "$mode"
