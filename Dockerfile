# Stage 1: Base image
FROM node:24-alpine AS base

# Set the working directory in the container
WORKDIR /app

# Install necessary system dependencies
# The seed command needs the Postgres 16 client tools and a tar that reads
# zstd (busybox tar does not), for `./run.sh --prod` with the local database.
RUN apk add --no-cache openssl openssl-dev postgresql16-client tar zstd

# Copy package.json, package-lock.json, and .npmrc (the latter carries
# legacy-peer-deps=true, required for the React 19 peer-dep set to install).
# Workspace member manifests must be present before npm install, or npm
# resolves the workspace-shaped lockfile against missing directories.
COPY package*.json .npmrc ./
COPY packages/db/package.json packages/db/
COPY packages/seed-pipeline/package.json packages/seed-pipeline/
COPY packages/subject-images/package.json packages/subject-images/
COPY packages/ui/package.json packages/ui/
COPY services/notis/package.json services/notis/

# Install dependencies
RUN npm install

# Expose the port the app runs on
EXPOSE 3000

# Stage 2: Production image
FROM base

# Accept build argument to toggle database commands
ARG USE_LOCAL_DB=true

# Set environment variables
ENV USE_LOCAL_DB=${USE_LOCAL_DB}
ENV APP_ENV=production

# Copy the rest of the application code
COPY . .

# Prepare start script
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Start the application
ENTRYPOINT ["docker-entrypoint.sh"]