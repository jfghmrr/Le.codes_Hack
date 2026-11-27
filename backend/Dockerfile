FROM rust:1.100-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY migrations ./migrations
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -r /var/lib/apt/lists \
    && mkdir -m 0700 /data && chown 65534:65534 /data
COPY --from=build /build/target/release/movelogic-backend /usr/local/bin/
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/movelogic-backend"]
