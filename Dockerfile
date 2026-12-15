FROM node:22.16.0-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY backend/src /backend/src
COPY backend/scripts/examples.mjs /backend/scripts/examples.mjs
COPY web/ ./
RUN node /backend/scripts/examples.mjs --check
RUN npm run build

FROM node:22.16.0-bookworm-slim
WORKDIR /app
COPY --chown=node:node backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node backend/src ./src
COPY --chown=node:node backend/scripts ./scripts
COPY --chown=node:node web/src/config.ts /web/src/config.ts
COPY --from=web --chown=node:node /web/dist ./web
# Writable place for STATE_FILE (used approvals). Mount a volume here when LIVE_EXECUTION=1.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV PAPER_QUOTE_PROVIDER=jupiter
ENV VALIDATION_REPORT=/app/data/live-validation.json PORT=8787 WEB_DIR=/app/web NODE_ENV=production
EXPOSE 8787
CMD ["node","src/server.mjs"]
