# Multi-stage build for Render (Signaling Server + Browser Controller SPA)
FROM node:22-alpine AS builder

WORKDIR /app

# 1. Install and build @anydesk/shared
COPY shared/package.json shared/package-lock.json* ./shared/
RUN npm --prefix shared install
COPY shared/tsconfig.json ./shared/
COPY shared/src ./shared/src
RUN npm --prefix shared run build

# 2. Install and build server
COPY server/package.json server/package-lock.json* ./server/
RUN npm --prefix server install
COPY server/tsconfig.json ./server/
COPY server/src ./server/src
RUN npm --prefix server run build

# 3. Install and build client SPA
COPY client/package.json client/package-lock.json* ./client/
RUN npm --prefix client install
COPY client/tsconfig.json client/vite.config.ts client/index.html ./client/
COPY client/src ./client/src
RUN npm --prefix client run build

# Production stage
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
ENV CLIENT_DIST_DIR=/app/client/dist

# Copy built shared package + server prod dependencies
COPY --from=builder /app/shared/package.json ./shared/package.json
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/package.json ./server/package.json
COPY --from=builder /app/server/package-lock.json* ./server/
RUN npm --prefix server install --omit=dev

# Copy built server + client static bundle
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 4000

CMD ["node", "server/dist/index.js"]
