#!/usr/bin/env bash
# Runs the chat lambda tests (tests/chat.test.mjs) with no AWS account:
# a local DynamoDB stand-in and a local stand-in for the WebSocket management API.
# Needs Node 20+. Installs lambda/chat's own dependencies the first time (they are
# the real AWS SDK packages the Lambda runs with).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
if [ ! -d lambda/chat/node_modules ]; then
  (cd lambda/chat && npm install --no-audit --no-fund)
fi
node tests/chat.test.mjs
