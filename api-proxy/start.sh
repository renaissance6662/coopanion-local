#!/bin/sh
# Start the local OpenAI-compatible proxy with the project-local Node 22 runtime when present.
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$DIR/.." && pwd)
NODE="$ROOT/.tools/fnm/node-versions/v22.24.0/installation/bin/node"
if [ ! -x "$NODE" ]; then
  NODE=$(command -v node || true)
fi
if [ -z "${NODE:-}" ]; then
  echo "Node.js 22 not found; install Node 22 or run with the bundled runtime." >&2
  exit 1
fi
exec "$NODE" "$DIR/server.mjs"
