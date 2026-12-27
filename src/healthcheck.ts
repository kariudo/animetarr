// Used by the image's HEALTHCHECK. The port may be set only in a mounted .env,
// so it is read the same way as the server reads it.
import { DEFAULT_PORT, loadEnvFile } from "./envFile";

loadEnvFile(".env", process.env);
const port = process.env.API_PORT?.trim() || DEFAULT_PORT;

// fetch ignores http_proxy, unlike wget.
fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(4000) }).then(
  (response) => process.exit(response.ok ? 0 : 1),
  () => process.exit(1)
);
