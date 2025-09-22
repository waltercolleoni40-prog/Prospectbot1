#!/bin/sh
set -e
# Run migrations, then start app
echo "Running migrations..."
node migrate.js
echo "Starting app..."
node index.js
