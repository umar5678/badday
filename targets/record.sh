#!/usr/bin/env bash
# Records one target with `badday record` and no terminal: starts the proxy, runs the session script
# of the target through it as two users, ends the recording and writes targets/<name>/learned.config.json.
#   targets/record.sh <name> <address of the backend> [proxy port]
# The session script is targets/<name>/session.sh. It gets the proxy address and the user name, and
# does what a person does in the app: log in, create a record, open it, change it, list, delete.
set -euo pipefail
name=$1; target=$2; port=${3:-4010}
here=$(cd "$(dirname "$0")" && pwd)
node "$here/../dist/cli.js" record --target "$target" --port "$port" --out "$here/$name/learned.config.json" --force > "$here/$name/record.log" 2>&1 &
pid=$!
for _ in $(seq 1 50); do curl -s -o /dev/null "http://localhost:$port/__badday/status" && break; sleep 0.1; done
bash "$here/$name/session.sh" "http://localhost:$port" alice
curl -s -o /dev/null -X POST "http://localhost:$port/__badday/next/bob"
bash "$here/$name/session.sh" "http://localhost:$port" bob
curl -s -o /dev/null -X POST "http://localhost:$port/__badday/done"
wait $pid || true
cat "$here/$name/record.log"
