#!/bin/sh
# Copies the mounted host key and authorized_keys with the ownership and modes sshd requires, then runs sshd.
set -eu
install -d -m 0755 /etc/ssh/sim
install -m 0600 /run/sim/host_ed25519_key /etc/ssh/sim/host_ed25519_key
install -m 0644 /run/sim/authorized_keys /etc/ssh/sim/authorized_keys
exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config
