#!/bin/sh
set -e

# Apply versioned Drizzle SQL migrations before starting the server (LIV-258).
# Bounded so a transient database lock never hangs a deploy past the healthcheck timeout.
if [ -n "$DATABASE_URL" ]; then
  echo "[virvi-server] Running versioned database migrations..."
  timeout 60 node /app/apps/server/dist/db/migrate.js || {
    echo "[virvi-server] ERROR: database migrations failed — aborting boot" >&2
    exit 1
  }
fi

# Verify static dashboard bundle exists
echo "[virvi-server] CWD: $(pwd)"
echo "[virvi-server] DASHBOARD_DIR: $DASHBOARD_DIR"
ls -la "${DASHBOARD_DIR:-./dashboard}/" 2>&1 | head -5 || echo "[virvi-server] WARNING: dashboard dir missing!"

# Start the server
exec node apps/server/dist/index.js
