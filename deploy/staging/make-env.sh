#!/bin/sh
# Creates fresh staging secrets and SSH keys in DIR on the staging host; prints nothing secret.
#   sh deploy/staging/make-env.sh DIR
# DIR/staging.env: POSTGRES_PASSWORD, DATABASE_URL, MOVELOGIC_API_SECRET, MOVELOGIC_WORKER_KEY (mode 0600).
# DIR/sim: host key and authorized_keys of the stand-in GPU host sshd. DIR/tunnel: the tunnel's private key and the
# pinned known_hosts. The tunnel container runs as uid 10001, so the key must then be handed to it:
#   sudo chown 10001:10001 DIR/tunnel/key
set -eu
dir=${1:?usage: make-env.sh DIR}
umask 077
if [ -e "$dir/staging.env" ]; then echo "$dir/staging.env exists; not overwriting" >&2; exit 1; fi
mkdir -p "$dir/sim" "$dir/tunnel"
pw=$(openssl rand -hex 32)
{
  echo "POSTGRES_PASSWORD=$pw"
  echo "DATABASE_URL=postgres://movelogic:$pw@db:5432/movelogic"
  echo "MOVELOGIC_API_SECRET=$(openssl rand -hex 48)"
  echo "MOVELOGIC_WORKER_KEY=$(openssl rand -hex 32)"
} > "$dir/staging.env"
ssh-keygen -q -t ed25519 -N '' -C movelogic-staging-gpu-host -f "$dir/sim/host_ed25519_key"
ssh-keygen -q -t ed25519 -N '' -C movelogic-staging-api-tunnel -f "$dir/tunnel/key"
printf 'restrict,port-forwarding,permitopen="gpu-worker:7317" %s\n' "$(cat "$dir/tunnel/key.pub")" > "$dir/sim/authorized_keys"
printf '[gpu-host]:2222 %s\n' "$(cut -d' ' -f1,2 "$dir/sim/host_ed25519_key.pub")" > "$dir/tunnel/known_hosts"
chmod 0644 "$dir/sim/authorized_keys" "$dir/tunnel/known_hosts"
chmod 0755 "$dir/sim" "$dir/tunnel"
echo "created $dir/staging.env, $dir/sim, $dir/tunnel"
