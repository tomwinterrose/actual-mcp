FROM node:24.14.0-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++
COPY package*.json tsconfig*.json ./
RUN npm ci --ignore-scripts && npm rebuild better-sqlite3 --build-from-source --nodedir=/usr/local
COPY src src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24.14.0-bookworm-slim AS exporter
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/build build
USER 1000:1000
CMD ["sh","-c","while :; do timeout 20m node build/private/exporter.js >/dev/null 2>&1 || echo 'Refresh failed' >&2; sleep 21600; done"]

FROM build AS isolated
RUN rm -rf node_modules/@actual-app node_modules/better-sqlite3

FROM node:24.14.0-bookworm-slim AS mcp
WORKDIR /app
COPY --from=isolated /app/package.json ./
COPY --from=isolated /app/node_modules node_modules
COPY --from=isolated /app/build/index.js build/
COPY --from=isolated /app/build/private/http.js /app/build/private/report.js build/private/
COPY --from=isolated /app/build/core/aggregation/group-by.js build/core/aggregation/
USER 1000:1000
CMD ["node","build/index.js"]
