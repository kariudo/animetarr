import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import express, { type RequestHandler, type Router } from "express";

/** Find the built UI, which is in ./ui or ./dist/ui. */
export function findUiPath(): string {
  const candidates = [join(process.cwd(), "ui"), join(process.cwd(), "dist", "ui")];
  const uiPath = candidates.find((path) => existsSync(path));
  if (!uiPath) {
    throw new Error("Unable to find UI path. Did you run 'npm run build:ui'?");
  }
  return uiPath;
}

/**
 * Everything comes from this server, except the covers of the shows and the posters
 * of the series and movies that they may be. The player is only loaded to play a
 * trailer.
 */
const POLICY = [
  "default-src 'self'",
  "img-src 'self' data: https://*.anilist.co https://artworks.thetvdb.com https://image.tmdb.org",
  "frame-src https://www.youtube-nocookie.com",
  // Angular adds the styles of a component when it is first shown.
  "style-src 'self' 'unsafe-inline'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
];

/**
 * @param frameAncestors Origins that may show the UI in a frame, such as a
 * dashboard. Others may not, because they could trick someone into clicking on
 * something. The cookie is SameSite=Strict, so signing in only works in a frame
 * of the same site: another port or subdomain, but not another domain.
 */
export function securityHeaders(frameAncestors: readonly string[] = []): RequestHandler {
  const policy = [...POLICY, ["frame-ancestors 'self'", ...frameAncestors].join(" ")].join("; ");
  return (_req, res, next) => {
    res.set({
      "Content-Security-Policy": policy,
      "X-Content-Type-Options": "nosniff",
      // The address of a private server is nobody else's business.
      "Referrer-Policy": "same-origin",
    });
    next();
  };
}

export function root(uiPath: string): Router {
  const router = express.Router();

  // Use static files middleware.
  router.use(
    express.static(uiPath, {
      setHeaders: (res, path) => {
        // The name of these has a hash of what is in them.
        const isFinal = /-[\w-]{8}\.(js|css|woff2)$/.test(path);
        res.setHeader("Cache-Control", isFinal ? "public, max-age=31536000, immutable" : "no-cache");
      },
    })
  );

  // also serve other Angular routes as index.html
  router.get(["/dashboard{/*rest}", "/login", "/settings"], (_req, res) => {
    res.set("Cache-Control", "no-cache");
    res.sendFile(join(uiPath, "index.html"), { cacheControl: false });
  });

  // The licenses of everything that is part of the UI and of the server.
  router.get("/licenses.txt", (_req, res) => {
    const texts = [join(uiPath, "ui-licenses.txt"), join(uiPath, "..", "server-licenses.txt")]
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path, "utf8"));
    res.type("text/plain").send(texts.join("\n") || "The licenses are only included in a build.\n");
  });

  return router;
}
