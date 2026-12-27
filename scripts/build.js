// Bundles the server and its dependencies into one ES module, dist/app.js, and
// the image's health check into dist/healthcheck.js.
// The UI is built separately into dist/ui, so this must not clear dist.
import { build } from "esbuild";

await build({
  // The health check is a separate file so that it starts quickly.
  entryPoints: { app: "src/index.ts", healthcheck: "src/healthcheck.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  sourcemap: true,
  legalComments: "linked",
  logLevel: "info",
  // CommonJS dependencies (e.g. Express) call require() for Node built-ins,
  // which does not exist in an ES module.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});
