#!/bin/sh
# One SSH session that only forwards; it exits when the link or the forward fails, and the container restarts.
set -eu
exec ssh -N -T \
  -o BatchMode=yes -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=/run/tunnel/known_hosts -o IdentitiesOnly=yes -i /run/tunnel/key \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 \
  -p "${MOVELOGIC_TUNNEL_PORT:-22}" \
  -L "0.0.0.0:7317:${MOVELOGIC_TUNNEL_REMOTE:-127.0.0.1:7317}" \
  "${MOVELOGIC_TUNNEL_TARGET:?set MOVELOGIC_TUNNEL_TARGET}"
