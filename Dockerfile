FROM node:22-alpine

ARG SPEEDTEST_VERSION=1.2.0
# Official Ookla Speedtest CLI (static binary). Using it means accepting Ookla's EULA/GDPR terms.
RUN apk add --no-cache tzdata curl \
 && case "$(uname -m)" in \
      x86_64) A=x86_64 ;; aarch64) A=aarch64 ;; armv7l) A=armhf ;; armv6l) A=armel ;; i686|i386) A=i386 ;; *) A=x86_64 ;; \
    esac \
 && curl -fsSL "https://install.speedtest.net/app/cli/ookla-speedtest-${SPEEDTEST_VERSION}-linux-${A}.tgz" | tar xz -C /usr/local/bin speedtest \
 && chmod +x /usr/local/bin/speedtest \
 && apk del curl

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY public ./public

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    TZ=Europe/Lisbon

EXPOSE 8080
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/index.js"]
