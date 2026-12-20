# Build stage: cross-compiles on the build machine for the target platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.4-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY tsconfig.json ./
COPY locales ./locales
COPY src ./src

ARG TARGETARCH
RUN bun run build --target="bun-linux-$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64)-musl"

# Production stage: the single binary, no runtime or sources.
FROM alpine:3.25

# libstdc++ and libgcc are needed by the Bun binary; tini forwards signals.
RUN apk add --no-cache libstdc++ libgcc tini && \
    addgroup -g 1001 -S beatdock && \
    adduser -S beatdock -u 1001 -G beatdock

WORKDIR /app

COPY --from=builder /app/dist/beatdock ./beatdock
# Playback history and settings (DATABASE_PATH default); mount a volume here.
RUN install -d -o beatdock -g beatdock /app/data

USER beatdock

ENTRYPOINT ["/sbin/tini", "--"]

# Unhealthy once the bot stops rewriting its heartbeat file.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD [ $(($(date +%s) - $(stat -c %Y "${HEALTHCHECK_HEARTBEAT_PATH:-/tmp/beatdock-alive}" || echo 0))) -lt 120 ]

CMD ["./beatdock"]
