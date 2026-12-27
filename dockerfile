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
# mounted /app/.env. Startup names any setting that is missing.
ENV NODE_ENV=production

# .env.example lists the required settings and is read at startup.
COPY package.json LICENSE.md .env.example ./
COPY --from=server /build/dist ./dist
COPY --from=ui /build/dist/ui ./dist/ui

EXPOSE 3000
USER node
# Reads .env because API_PORT may be set only there. Uses fetch because wget
# would go through http_proxy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "--env-file-if-exists=.env", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3000)+'/version').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/app.js"]
