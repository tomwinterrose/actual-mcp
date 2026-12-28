FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS compile
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++
COPY package*.json tsconfig*.json ./
RUN npm ci --ignore-scripts && npm rebuild better-sqlite3 --build-from-source --nodedir=/usr/local
COPY src src
RUN npm run build

FROM compile AS test
COPY vitest.config.ts ./
# Unit tests use synthetic data only; deny external network access.
RUN --network=none npm test

FROM compile AS build
RUN npm prune --omit=dev --ignore-scripts

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS exporter
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/build build
USER 1000:1000
CMD ["sh","-c","while :; do timeout 20m node build/private/exporter.js >/dev/null 2>&1 || echo 'Refresh failed' >&2; sleep 21600; done"]

FROM build AS isolated
RUN npm pkg delete dependencies.@actual-app/api dependencies.@actual-app/core dependencies.dotenv dependencies.zod-to-json-schema \
    && npm prune --omit=dev --ignore-scripts --offline \
    && test ! -d node_modules/@actual-app/api && test ! -d node_modules/better-sqlite3

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS mcp
WORKDIR /app
COPY --from=isolated /app/package.json ./
COPY --from=isolated /app/node_modules node_modules
COPY --from=isolated /app/build/index.js build/
COPY --from=isolated /app/build/private/http.js /app/build/private/report.js build/private/
COPY --from=isolated /app/build/core/aggregation/group-by.js build/core/aggregation/
USER 1000:1000
CMD ["node","build/index.js"]
