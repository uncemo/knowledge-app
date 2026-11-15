#!/usr/bin/env bash
# A local API with demo data, for building and checking the app.
#
# It can never touch the real data: it runs from a folder with no .env, against a local
# database (knowledge_demo), with no AI keys and no hosted file storage. Notes sent to it
# are saved but wait unfiled, since there are no AI keys.
#
#   apps/api/scripts/demo_server.sh            start on http://localhost:8100
#   apps/api/scripts/demo_server.sh --reset    wipe the demo database and seed it again
#
# Token for the app: demo-token
set -euo pipefail
API_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUN_DIR="${TMPDIR:-/tmp}/knowledge-demo"
mkdir -p "$RUN_DIR/files"

export ENVIRONMENT=development
export DATABASE_URL="postgresql+asyncpg://localhost/knowledge_demo"
export API_TOKEN="demo-token"
export ANTHROPIC_API_KEY="" VOYAGE_API_KEY="" TRANSCRIBE_API_KEY=""
export STORAGE_URL="" STORAGE_KEY="" STORAGE_DIR="$RUN_DIR/files"
export SUGGEST_EVERY_HOURS=0 TIMEZONE="Europe/London"

case "$DATABASE_URL" in *localhost/knowledge_demo) ;; *) echo "refusing: not the demo database" >&2; exit 1;; esac

cd "$RUN_DIR"   # no .env here, so nothing real is picked up
PY="$API_DIR/.venv/bin/python"
if [ "${1:-}" = "--reset" ]; then
  /opt/homebrew/opt/postgresql@17/bin/dropdb --if-exists knowledge_demo
  rm -rf "$RUN_DIR/files" && mkdir -p "$RUN_DIR/files"
fi
PYTHONPATH="$API_DIR" "$PY" -c "import asyncio; from app.migrate import ensure_database, apply_migrations; u='$DATABASE_URL'; asyncio.run(ensure_database(u)); asyncio.run(apply_migrations(u))"
if [ -f "$API_DIR/scripts/seed_demo.py" ]; then
  PYTHONPATH="$API_DIR" "$PY" "$API_DIR/scripts/seed_demo.py"
fi
exec "$API_DIR/.venv/bin/uvicorn" app.main:app --app-dir "$API_DIR" --host 127.0.0.1 --port "${PORT:-8100}"
