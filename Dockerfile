ARG BASE=node:24.24.0-bookworm-slim
FROM ${BASE} AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN --mount=type=cache,target=/root/.npm CW_COMPACT_WEB=1 npm run build && npm prune --omit=dev --ignore-scripts --offline --no-audit --no-fund \
    && node --input-type=module -e "import { compactRuntime } from './scripts/compact-runtime.mjs'; compactRuntime('/build')" \
    && find dist/host dist/protocol -name '*.js.map' -delete \
    && find dist/web -type f -exec chmod 0644 '{}' +

FROM ${BASE} AS host
WORKDIR /app
COPY --from=build /build/package.json /build/LICENSE /build/NOTICE /build/THIRD_PARTY_NOTICES.txt ./
COPY --from=build /build/node_modules ./node_modules
COPY --from=build /build/dist/host ./dist/host
COPY --from=build /build/dist/protocol ./dist/protocol
COPY --from=build /build/dist/web ./dist/web
COPY --from=build /build/examples/materials/orders.csv ./examples/materials/
RUN chmod 0644 package.json LICENSE NOTICE THIRD_PARTY_NOTICES.txt examples/materials/orders.csv && mkdir -p /data && chown node:node /data
ENV CW_HOME=/data CW_OLLAMA=0 CW_CONNECT_LISTEN=0.0.0.0 CW_CONNECT_PORT=4748 CW_CONNECT_URL=http://127.0.0.1:4748
EXPOSE 4748
USER node
HEALTHCHECK --interval=30s --start-period=10s --timeout=5s CMD node dist/host/main.js status >/dev/null || exit 1
ENTRYPOINT ["node","dist/host/main.js"]
CMD ["serve"]
