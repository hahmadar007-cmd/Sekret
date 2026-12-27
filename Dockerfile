FROM gcc:14-bookworm AS compile
WORKDIR /src
COPY Makefile ./
COPY server/ server/
RUN make

FROM debian:bookworm-slim AS core
COPY --from=compile /src/sekret_server /usr/local/bin/
USER nobody
CMD ["sekret_server"]

FROM node:22-bookworm-slim AS api
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY backend/ ./
USER node
CMD ["sh","-ec","export DATABASE_URL=postgresql://sekret:$(cat /keys/db)@db:5432/sekret JWT_SECRET=$(cat /keys/jwt); node db/init.js; exec node server.js"]

FROM node:22-bookworm-slim AS client
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM caddy:2-alpine AS web
COPY --from=client /app/dist /srv
COPY Caddyfile /etc/caddy/Caddyfile

# Single-instance PaaS target. Compose continues to select core, api and web.
FROM node:22-bookworm-slim AS hosted
WORKDIR /app
ENV NODE_ENV=production PORT=8080 HOSTED=1
COPY backend/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY backend/*.js ./
COPY backend/db/ db/
COPY backend/websocket/ websocket/
COPY --from=compile /src/sekret_server /usr/local/bin/sekret_server
COPY --from=client /app/dist public/
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=4s --start-period=60s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1))"
CMD ["node","supervise.js"]
