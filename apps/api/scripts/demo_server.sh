#!/usr/bin/env bash
# A local API with demo data, for building and checking the app.
#
# It can never touch the real data: it runs from a folder with no .env, against a local
# database (knowledge_demo, or knowledge_demo_big with --big), with no AI keys and no hosted
# file storage. Notes sent to it are saved but wait unfiled, since there are no AI keys.
#
#   apps/api/scripts/demo_server.sh                  start on http://localhost:8100
#   apps/api/scripts/demo_server.sh --reset          wipe the demo database and seed it again
#   apps/api/scripts/demo_server.sh --big [--reset]  the big map (~3,000 pages, ~8,000 lines) in
#                                                    its own database, knowledge_demo_big
#   apps/api/scripts/demo_server.sh --stress [--reset]  1,000 people and STRESS_LINES lines
#                                                    between them (default 20,000, at most
#                                                    499,500), in knowledge_demo_stress
#   PORT=8110 ...                                    another port
#   DEMO_DB=knowledge_demo_big ...                   same as --big (only these two names work)
#
# Token for the app: demo-token
set -euo pipefail
API_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RESET=0
DEMO_DB="${DEMO_DB:-knowledge_demo}"
for arg in "$@"; do
  case "$arg" in
    --reset) RESET=1 ;;
    --big) DEMO_DB=knowledge_demo_big ;;
    --stress) DEMO_DB=knowledge_demo_stress ;;
    *) echo "unknown option: $arg" >&2; exit 1 ;;
  esac
done
case "$DEMO_DB" in knowledge_demo|knowledge_demo_big|knowledge_demo_stress) ;; *) echo "refusing: DEMO_DB must be knowledge_demo, knowledge_demo_big or knowledge_demo_stress" >&2; exit 1;; esac

RUN_DIR="${TMPDIR:-/tmp}/$DEMO_DB"
[ "$DEMO_DB" = knowledge_demo ] && RUN_DIR="${TMPDIR:-/tmp}/knowledge-demo"
mkdir -p "$RUN_DIR/files"

export ENVIRONMENT=development
export DATABASE_URL="postgresql+asyncpg://localhost/$DEMO_DB"
export API_TOKEN="demo-token"
export ANTHROPIC_API_KEY="" VOYAGE_API_KEY="" TRANSCRIBE_API_KEY=""
export STORAGE_URL="" STORAGE_KEY="" STORAGE_DIR="$RUN_DIR/files"
export SUGGEST_EVERY_HOURS=0 TIMEZONE="Europe/London"

case "$DATABASE_URL" in postgresql+asyncpg://localhost/knowledge_demo|postgresql+asyncpg://localhost/knowledge_demo_big|postgresql+asyncpg://localhost/knowledge_demo_stress) ;; *) echo "refusing: not a demo database" >&2; exit 1;; esac

cd "$RUN_DIR"   # no .env here, so nothing real is picked up
PY="$API_DIR/.venv/bin/python"
if [ "$RESET" = 1 ]; then
  /opt/homebrew/opt/postgresql@17/bin/dropdb --if-exists "$DEMO_DB"
  rm -rf "$RUN_DIR/files" && mkdir -p "$RUN_DIR/files"
fi
PYTHONPATH="$API_DIR" "$PY" -c "import asyncio; from app.migrate import ensure_database, apply_migrations; u='$DATABASE_URL'; asyncio.run(ensure_database(u)); asyncio.run(apply_migrations(u))"
if [ "$DEMO_DB" = knowledge_demo_stress ]; then
  PYTHONPATH="$API_DIR" "$PY" "$API_DIR/scripts/seed_stress_map.py"
elif [ "$DEMO_DB" = knowledge_demo_big ]; then
  PYTHONPATH="$API_DIR" "$PY" "$API_DIR/scripts/seed_big_map.py"
elif [ -f "$API_DIR/scripts/seed_demo.py" ]; then
  PYTHONPATH="$API_DIR" "$PY" "$API_DIR/scripts/seed_demo.py"
fi
exec "$API_DIR/.venv/bin/uvicorn" app.main:app --app-dir "$API_DIR" --host 127.0.0.1 --port "${PORT:-8100}"
