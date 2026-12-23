#!/bin/sh
set -e

if [ -d /data ]; then
  mkdir -p /data/films /data/.framer-workspace
  rm -rf /app/lemo-opuscar/films /app/.framer-workspace
  ln -s /data/films /app/lemo-opuscar/films
  ln -s /data/.framer-workspace /app/.framer-workspace
fi

exec "$@"
