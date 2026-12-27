import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type Router } from "express";

/** Find the built UI, which is in ./ui or ./dist/ui. */
export function findUiPath(): string {
  const candidates = [join(process.cwd(), "ui"), join(process.cwd(), "dist", "ui")];
  const uiPath = candidates.find((path) => existsSync(path));
  if (!uiPath) {
    throw new Error("Unable to find UI path. Did you run 'ng build' for the UI?");
  }
  return uiPath;
}

export function root(uiPath: string): Router {
  const router = express.Router();

  // Use static files middleware.
  router.use(express.static(uiPath));

  // also serve other Angular routes as index.html
  router.get(["/dashboard", "/login"], (_req, res) => {
    res.sendFile(join(uiPath, "index.html"));
  });

  return router;
}
