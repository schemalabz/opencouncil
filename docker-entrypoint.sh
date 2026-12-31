#!/bin/sh
set -e

# docker-compose.yml sets APP_ENV, USE_LOCAL_DB and the ports.

# The database service of docker-compose.yml takes the place of the URLs of the env file,
# which can name a remote database.
if [ "$USE_LOCAL_DB" = "true" ]; then
  export DATABASE_URL="postgresql://${DATABASE_USER}:${DATABASE_PASSWORD}@db:${DB_PORT}/${DATABASE_NAME}?sslmode=disable"
  export DIRECT_URL="$DATABASE_URL"
fi

# exec.sh passes its command here, so that the command gets the same database as the app.
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

echo "🚀 Starting application in $APP_ENV mode"

# The checkout is mounted: its node_modules can be missing or behind package-lock.json.
if [ "$APP_ENV" = "development" ]; then
  echo "📦 Ensuring dependencies are in sync..."
  npm install
fi

if [ "$USE_LOCAL_DB" = "true" ]; then
  echo "🔧 Using LOCAL dockerized database on port $DB_PORT: running migrations and seeding..."
  # db is the database service of docker-compose.yml, so the seed tools may write to it.
  npm run db:deploy:seed -- --trust-host db
else
  echo "🌐 Using REMOTE database: running migrations (but NOT seeding)..."
  npm run db:deploy
fi

if [ "$APP_ENV" = "production" ]; then
  echo "🏗️ Building and starting production server on port $APP_PORT..."
  npm run production:build
  exec npx next start -p "$APP_PORT"
fi

echo "✨ Starting Prisma Studio on port $PRISMA_STUDIO_PORT..."
# Studio listens only on 127.0.0.1 of the container, where the published port does
# not arrive. A forwarder takes the published port, so Studio needs another one.
# The container has no browser: without "--browser none" Studio stops when it opens one.
# The only thing that Studio writes to stdout is its address inside the container.
STUDIO_PORT=15555
while [ "$STUDIO_PORT" = "$PRISMA_STUDIO_PORT" ] || [ "$STUDIO_PORT" = "$APP_PORT" ]; do
  STUDIO_PORT=$((STUDIO_PORT + 1))
done
npx prisma studio --port "$STUDIO_PORT" --browser none > /dev/null &
node --import tsx scripts/docker-studio-forwarder.ts "$PRISMA_STUDIO_PORT" "$STUDIO_PORT" &
echo "🔄 Starting development server on port $APP_PORT with hot reload..."
npx next dev --turbo -p "$APP_PORT"
