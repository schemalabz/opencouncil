# syntax=docker/dockerfile:1
FROM node:24-alpine3.23 AS base

WORKDIR /app

# The seed restore needs the Postgres 16 client tools and a tar that reads zstd
# (busybox tar does not). Alpine 3.25 has no postgresql16-client.
RUN apk add --no-cache openssl postgresql16-client tar zstd

ENTRYPOINT ["sh", "./docker-entrypoint.sh"]

# docker-compose.yml mounts the checkout over /app, and the entrypoint installs the
# packages there: this image holds neither.
FROM base AS development

FROM base AS production

# Only the manifests, so that a change of the code does not install the packages again.
COPY package.json package-lock.json .npmrc ./
COPY --parents packages/*/package.json services/*/package.json ./
RUN npm ci

COPY . .
