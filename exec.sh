#!/usr/bin/env bash
# Runs a command in the development container, on the database that the app uses.
# It starts the container with ./run.sh when it does not run.
#
# Usage: ./exec.sh <command> [args...]
#   ./exec.sh npx prisma migrate status
#   ./exec.sh npx tsx scripts/find_duplicate_subjects.ts --city chania
#   ./exec.sh sh                        # Interactive shell
set -e

if [ $# -eq 0 ]; then
    sed -n '2,/^set -e/{/^#/s/^# \{0,1\}//p}' "$0"
    exit 0
fi

if [ -z "$(docker compose ps --quiet --status running app-dev)" ]; then
    ./run.sh --detached
fi

# The entrypoint sets the database URL.
docker compose exec app-dev sh ./docker-entrypoint.sh "$@"
