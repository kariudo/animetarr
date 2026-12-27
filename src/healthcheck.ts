// Used by the image's HEALTHCHECK. The port may be set only in a mounted .env,
// so it is read the same way as the server reads it.
import { get } from "node:http";

import { DEFAULT_PORT, loadEnvFile } from "./envFile";

loadEnvFile(".env", process.env);
const port = process.env.API_PORT?.trim() || DEFAULT_PORT;

// Not fetch, which refuses some ports, nor wget, which would use http_proxy.
get(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(4000) }, (response) =>
  process.exit(response.statusCode === 200 ? 0 : 1)
).on("error", () => process.exit(1));
