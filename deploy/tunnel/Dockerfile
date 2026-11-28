# SSH client that forwards :7317 on the compose network to the GPU worker's loopback port on the GPU host.
# Encryption, integrity and the GPU host's identity come from SSH (pinned known_hosts, no first-use trust); the
# worker key in every request is checked by the worker as before.
FROM alpine:3.22
RUN apk add --no-cache openssh-client-default \
 && adduser -D -H -u 10001 tunnel
COPY tunnel.sh /usr/local/bin/tunnel.sh
RUN chmod 0755 /usr/local/bin/tunnel.sh
USER 10001:10001
EXPOSE 7317
ENTRYPOINT ["/usr/local/bin/tunnel.sh"]
