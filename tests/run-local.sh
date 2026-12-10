#!/usr/bin/env bash
# Runs the tests against a REAL MySQL 8 server and the real backend (AUTH_MODE=dev). Needs Node 20+.
# MySQL source, first match wins:
#   1) MYSQL_HOME=/path/to/mysql-8.0.x-linux-glibc2.28-x86_64  (the generic binary tarball from dev.mysql.com, unpacked)
#   2) `mysqld` found in PATH (apt install mysql-server, or brew install mysql)
# S3 is not called (only presigned URLs are generated offline). Cognito is not called. DynamoDB is replaced by tests/fake-dynamo.mjs (an in-memory stand-in, only for the cart).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
if [ -n "$MYSQL_HOME" ]; then MYSQLD="$MYSQL_HOME/bin/mysqld"; MYSQL="$MYSQL_HOME/bin/mysql"; else MYSQLD="$(command -v mysqld)"; MYSQL="$(command -v mysql)"; fi
[ -x "$MYSQLD" ] || { echo "mysqld not found: set MYSQL_HOME or install mysql-server"; exit 2; }
(cd backend && npm install --no-audit --no-fund >/dev/null)
D=$(mktemp -d); PORT_DB=33307; SOCK="$D/my.sock"
"$MYSQLD" --no-defaults --initialize-insecure --datadir="$D/data" --basedir="${MYSQL_HOME:-/usr}" >"$D/init.log" 2>&1
"$MYSQLD" --no-defaults --datadir="$D/data" --basedir="${MYSQL_HOME:-/usr}" --port=$PORT_DB --socket="$SOCK" --mysqlx=OFF --bind-address=127.0.0.1 >"$D/mysqld.log" 2>&1 & DBPID=$!
trap 'kill $DYPID $DBPID $(cat /tmp/souqy-be.pid 2>/dev/null) 2>/dev/null; rm -rf "$D"' EXIT
for i in $(seq 1 60); do "$MYSQL" --no-defaults -uroot -S "$SOCK" -e "select 1" >/dev/null 2>&1 && break; sleep 1; done
"$MYSQL" --no-defaults -uroot -S "$SOCK" -e "CREATE DATABASE souqy CHARACTER SET utf8mb4; CREATE USER 'souqy'@'%' IDENTIFIED BY 'souqy'; GRANT ALL ON souqy.* TO 'souqy'@'%';"
M() { "$MYSQL" --no-defaults -usouqy -psouqy -h127.0.0.1 -P$PORT_DB souqy; }
M < db/schema.sql; M < db/seed.sql; M < db/schema.sql   # schema twice: must be re-runnable
FAKE_DYNAMO_PORT=8765 node tests/fake-dynamo.mjs & DYPID=$!
(cd backend; DYNAMO_ENDPOINT=http://127.0.0.1:8765 DB_HOST=127.0.0.1 DB_PORT=$PORT_DB AUTH_MODE=dev ENABLE_MOCK_PAY=true MEDIA_BUCKET=test-media RETURNS_BUCKET=test-returns AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=x EXPIRY_JOB_MS=5000 PORT=18080 node src/server.js & echo $! > /tmp/souqy-be.pid)
sleep 3
set +e
export API=http://127.0.0.1:18080 DB_HOST=127.0.0.1 DB_PORT=$PORT_DB
node tests/phase2.test.mjs; C1=$?
node tests/buyer.test.mjs; C2=$?
exit $((C1 || C2))
