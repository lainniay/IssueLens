#!/bin/sh
set -eu
if [ -z "${WORKER_API_TOKEN:-}" ]; then
    if [ "${ISSUELENS_INIT:-}" = 1 ] && [ ! -s /run/issuelens/token ]; then
        (umask 077 && node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))' > /run/issuelens/token.new)
        mv /run/issuelens/token.new /run/issuelens/token
    fi
    WORKER_API_TOKEN=$(cat /run/issuelens/token)
    export WORKER_API_TOKEN
fi
exec "$@"
