# Stufe 1: Scanner-Bündel bauen (braucht Dev-Abhängigkeiten, die nicht ins Endabbild kommen)
FROM node:26-slim AS vendor
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY client ./client
COPY scripts ./scripts
RUN npm run build:vendor

FROM node:26-slim
ENV NODE_ENV=production DB_PATH=/data/app.db
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY --from=vendor /build/public/vendor ./public/vendor
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.ts"]
