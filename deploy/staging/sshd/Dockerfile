# Stand-in for the GPU host's sshd in staging (deploy/staging/compose.gpu-host.yaml): one user without a shell that
# may only forward ports its key allows.
FROM alpine:3.22
RUN apk add --no-cache openssh-server \
 && adduser -D -s /sbin/nologin tunnel \
 && sed -i 's/^tunnel:!:/tunnel:*:/' /etc/shadow
COPY sshd_config /etc/ssh/sshd_config
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0644 /etc/ssh/sshd_config && chmod 0755 /usr/local/bin/entrypoint.sh
EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
