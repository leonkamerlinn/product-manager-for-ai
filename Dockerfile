# Plan desk: one Node 24 container (Express + node:sqlite), deployed to tv-vm behind Caddy.
# Node runs the TypeScript in server/ directly (type stripping), so only the UI is built.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts ./
COPY web ./web
COPY server ./server
RUN npx vite build

FROM node:24-slim AS app
ENV NODE_ENV=production \
    PORT=8080 \
    PM_HOST=0.0.0.0 \
    PM_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY --from=build /app/dist/web ./dist/web
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
