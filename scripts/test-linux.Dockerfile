# Linux-only acceptance harness. Mount the unpacked release read-only at /target.
FROM node:24.24.0-bookworm-slim
RUN apt-get -o Acquire::Retries=2 update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xvfb xauth dbus-x11 fonts-liberation fonts-noto-cjk \
      libasound2 libatk-bridge2.0-0 libdrm2 libgbm1 libgtk-3-0 libnss3 libxss1 libxtst6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /check
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund \
    && ln -s /target/resources/app/dist /check/dist
COPY scripts/test-desktop.mjs scripts/check-static.mjs scripts/check-clients.mjs ./scripts/
COPY test/fixtures/receipt.ts test/fixtures/form.ts ./test/fixtures/
USER node
ENV CW_EVIDENCE=/evidence
ENTRYPOINT ["dbus-run-session","--","xvfb-run","-a","-s","-screen 0 1600x1000x24","node","scripts/test-desktop.mjs","/target/CogineWork Next"]
