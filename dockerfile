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

# Don't set defaults for app settings here: they would override the values in a
# mounted /app/.env. Startup names any required setting that is missing;
# API_PORT, TVDB_API_KEY and TVDB_PIN are optional.
ENV NODE_ENV=production

COPY package.json LICENSE.md ./
COPY --from=server /build/dist ./dist
COPY --from=ui /build/dist/ui ./dist/ui

EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "--enable-source-maps", "dist/app.js"]
