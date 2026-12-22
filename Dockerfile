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
