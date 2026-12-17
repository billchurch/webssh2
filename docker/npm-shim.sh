#!/bin/sh
# Stand-in for npm in the runtime image, which ships no package manager.
# It keeps the documented `npm run hostkeys:prod [-- args]` working and runs
# nothing else: every other npm command exits non-zero and names the direct
# node command.
set -eu

if [ "$#" -ge 2 ] && [ "$1" = "run" ] && [ "$2" = "hostkeys:prod" ]; then
  shift 2
  # npm passes what follows `--` to the script; drop that one separator.
  if [ "$#" -ge 1 ] && [ "$1" = "--" ]; then
    shift
  fi
  cd /srv/webssh2
  exec node dist/scripts/host-key-seed.js "$@"
fi

cat >&2 <<'MSG'
npm is not installed in this image. It supports only the host-key CLI:
  npm run hostkeys:prod -- [options]
or, equivalently:
  node /srv/webssh2/dist/scripts/host-key-seed.js [options]
MSG
exit 1
