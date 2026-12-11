#!/bin/bash
set -euo pipefail
CWD=$(realpath ./);

mkdir -p $CWD/logs;

forever -f -a \
  -l $CWD/logs/forever.log \
  -o $CWD/logs/output.log \
  -e $CWD/logs/error.log \
  -c "./node_modules/.bin/dotenvx run -- node" server.js &
FOREVER_PID=$!

# In the container this script is PID 1, and `docker stop` signals PID 1 only.
# Run in the foreground, forever (and under it dotenvx, and under that the
# server) never heard about it: docker waited out its timeout and killed
# everything, with whatever requests were in flight. So forever runs in the
# background and the signal is passed on here, to the SERVER, which finishes
# the requests it is answering and exits (server.js stopOnSignal).
# A deploy that retires this container after moving traffic to its replacement
# (deployment-scripts, ZERO_DOWNTIME=1) loses no request that way.
# Same arrangement as service-discovery's start.sh.

# The server: the last process in the chain forever -> dotenvx -> node.
server_pid() {
  local pid=$FOREVER_PID child
  while child=$(pgrep -P "$pid" | head -1) && [ -n "$child" ]; do pid=$child; done
  if [ "$pid" != "$FOREVER_PID" ]; then echo "$pid"; fi
}

stop() {
  trap - TERM INT
  # Nothing below may end the script early: a kill of a process that has
  # already gone is expected here.
  set +e
  # forever is frozen first: left running it would start the server again the
  # moment it exits, and signalled it would kill the server outright.
  kill -STOP "$FOREVER_PID" 2>/dev/null
  local pid waited=0
  pid=$(server_pid)
  if [ -n "$pid" ]; then
    kill -TERM "$pid" 2>/dev/null
    # STOP_TIMEOUT_SECONDS: how long the server gets. Keep it under the
    # deploy's DRAIN_TIMEOUT (30 s), or docker kills it first.
    while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt $(( ${STOP_TIMEOUT_SECONDS:-28} * 10 )) ]; do
      sleep 0.1
      waited=$((waited + 1))
    done
  fi
  pkill -KILL -P "$FOREVER_PID" 2>/dev/null
  kill -KILL "$FOREVER_PID" 2>/dev/null
  exit 0
}
trap stop TERM INT

wait "$FOREVER_PID"
