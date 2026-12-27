import type { Server } from "node:http";

import { describeUnexpected } from "./errors";

/** Docker waits 10 seconds before it kills the container. */
const GRACE_MS = 5_000;

/**
 * Stop accepting requests, let the running ones finish (such as adding a series
 * to Sonarr) and close those that take longer than `graceMs`.
 */
export async function closeServer(server: Server, graceMs = GRACE_MS): Promise<void> {
  const timer = setTimeout(() => server.closeAllConnections(), graceMs);
  // close() closes the connections that are idle now. Browsers keep theirs open
  // after a running request finishes, so keep closing those too.
  const idle = setInterval(() => server.closeIdleConnections(), 50);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  clearTimeout(timer);
  clearInterval(idle);
}

/**
 * Shut down on Ctrl+C or `docker stop`. A second signal ends it at once.
 *
 * @param cleanUp Called once no request is running any more.
 */
export function shutDownOnSignal(server: Server, cleanUp: () => void): void {
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log(`Received ${signal}, shutting down.`);
    void closeServer(server)
      .then(cleanUp)
      .then(
        () => process.exit(0),
        (error: unknown) => {
          console.error(`Shutting down failed: ${describeUnexpected(error)}`);
          process.exit(1);
        }
      );
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
