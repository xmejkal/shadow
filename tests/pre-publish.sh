#!/usr/bin/env bash
# Run before publishing the artifact or merging: syntax-check every script, the search unit test, then the headless smoke test.
# Usage: SHADOW_ART_LOCAL_LIBS=/path/to/node_modules NODE_PATH=/path/to/playwright/node_modules tests/pre-publish.sh
set -euo pipefail
cd "$(dirname "$0")/.."
for script in js/*.js js/engines/*.js tests/*.js; do node --check "$script"; done
echo "Syntax OK"
node tests/parameter-search-test.js
node tests/sculpture-lab-core-test.js
node tests/smoke-test.js
