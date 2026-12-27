# Server bundle
FROM node:26-alpine AS server
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# UI. Angular 12 needs an older Node; only its static output is kept.
FROM node:16-alpine AS ui
WORKDIR /build/animetarr-ui
COPY animetarr-ui/package.json animetarr-ui/package-lock.json ./
RUN npm ci
COPY animetarr-ui ./
RUN npm run build

FROM node:26-alpine
WORKDIR /app

# Required settings without a default (PASSWORD, TVDB_API_KEY, SONARR_API_KEY,
# SONARR_API_BASE_URL) are left unset so startup names any that are missing.
ENV NODE_ENV=production \
    API_PORT=3000 \
    SONARR_QUALITY_PROFILE_ID=3 \
    SONARR_BASE_PATH=/downloads/anime/

# .env.example lists the required settings and is read at startup.
COPY package.json LICENSE.md .env.example ./
COPY --from=server /build/dist ./dist
COPY --from=ui /build/dist/ui ./dist/ui

EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${API_PORT}/version" || exit 1
CMD ["node", "--enable-source-maps", "dist/app.js"]
