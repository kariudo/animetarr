# Server bundle
FROM node:26-alpine AS server
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# UI. It uses the types of the API, which are part of the server's source.
FROM node:26-alpine AS ui
WORKDIR /build/animetarr-ui
COPY animetarr-ui/package.json animetarr-ui/package-lock.json ./
RUN npm ci
COPY src/models ../src/models
COPY animetarr-ui ./
RUN npm run build

FROM node:26-alpine
WORKDIR /app

# Don't set defaults for app settings here: they would override the values in a
# mounted /app/.env. Startup names any required setting that is missing;
# API_PORT, TVDB_API_KEY, TVDB_PIN, DATA_DIR, MATCH_THRESHOLD, TRUSTED_PROXIES,
# FRAME_ANCESTORS and PUBLIC_URL are optional.
ENV NODE_ENV=production
# Not a setting: the data directory that is used unless DATA_DIR is set.
ENV IMAGE_DATA_DIR=/data

COPY package.json LICENSE.md ./
COPY --from=server /build/dist ./dist
COPY --from=ui /build/dist/ui ./dist/ui

# A new named volume copies this owner and mode. Anyone may write, so that it
# also works for a container that runs as another user (`user:` in Compose).
# Not sticky (1777), which stops even root from opening another user's files.
#
# There is no VOLUME on purpose. It would give every container without a volume
# an anonymous one, which looks like the data is kept, but is left behind when
# the container is recreated. Without it, the server can tell and warns.
RUN install -d -o node -g node -m 0777 /data

EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "--enable-source-maps", "dist/app.js"]
