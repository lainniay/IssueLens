FROM node:26-bookworm-slim AS build
WORKDIR /srv
RUN npm install -g pnpm@12.23.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/api-client/package.json packages/api-client/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile
COPY . .
FROM node:26-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY --from=build /srv /srv
ENTRYPOINT ["sh","deploy/docker/service-entry.sh"]
CMD ["node","apps/worker/src/jobs/daemon.ts"]
