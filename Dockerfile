FROM oven/bun:1.4.5-alpine AS base
WORKDIR /app

FROM base AS build
COPY package.json bun.lock ./
COPY packages/telemetry/package.json packages/telemetry/
COPY apps/central/package.json apps/central/
COPY apps/agent/package.json apps/agent/
COPY apps/appserver/package.json apps/appserver/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build \
 && bun build --target=bun apps/central/src/server.ts --outdir /out/central \
 && cp apps/central/src/schema.sql /out/central/ && cp -r apps/web/dist /out/central/web \
 && bun build --target=bun apps/agent/src/index.ts --outdir /out/agent \
 && bun build --target=bun apps/appserver/src/index.ts apps/appserver/src/device.ts --outdir /out/appserver \
 && bun build --target=bun apps/simulator/src/index.ts --outdir /out/simulator

FROM base AS runtime
ENV NODE_ENV=production
RUN mkdir /data && chown bun:bun /data
USER bun

FROM runtime AS central
COPY --from=build /out/central ./
ENV WEB_ROOT=/app/web
CMD ["bun", "server.js"]

FROM runtime AS agent
COPY --from=build /out/agent ./
CMD ["bun", "index.js"]

FROM runtime AS appserver
COPY --from=build /out/appserver ./
CMD ["bun", "index.js"]


# root: tc needs the NET_ADMIN capability compose grants
FROM base AS simulator
RUN apk add --no-cache iproute2
COPY --from=build /out/simulator ./
CMD ["bun", "index.js"]
