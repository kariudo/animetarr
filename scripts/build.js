// Bundles the server and its dependencies into a single ES module, dist/app.js.
// The UI is built separately into dist/ui, so this must not clear dist.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/app.js",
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
