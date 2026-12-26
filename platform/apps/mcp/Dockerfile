# syntax=docker/dockerfile:1
# Standalone MCP server image. Build from the monorepo root:
#   docker build -f apps/mcp/Dockerfile -t getlayers-mcp .
FROM node:22-alpine AS builder
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/mcp ./apps/mcp
RUN pnpm install --frozen-lockfile --filter @getlayers/mcp...

FROM node:22-alpine AS runner
RUN corepack enable && apk add --no-cache dumb-init
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml /app/turbo.json /app/tsconfig.base.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps/mcp ./apps/mcp

EXPOSE 3001
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD wget -qO- http://127.0.0.1:3001/health || exit 1
ENTRYPOINT ["dumb-init", "--"]
CMD ["pnpm", "--filter", "@getlayers/mcp", "start"]
