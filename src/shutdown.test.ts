import { createServer, type RequestListener } from "node:http";
import { expect, it } from "vitest";

import { closeServer } from "./shutdown";
import { listen } from "./testing/stubServer";

async function startRequest(handler: RequestListener) {
  const server = createServer(handler);
  const baseUrl = await listen(server);
  const received = new Promise((resolve) => server.once("request", resolve));
  const response = fetch(baseUrl).then((r) => r.text());
  response.catch(() => undefined);
  await received;
  return { server, baseUrl, response };
}

it("lets a running request finish, then closes at once and refuses new ones", async () => {
  const { server, baseUrl, response } = await startRequest((_req, res) => {
    setTimeout(() => res.end("done"), 50);
  });
  const started = performance.now();
  await closeServer(server, 5000);
  expect(performance.now() - started).toBeLessThan(1000);
  await expect(response).resolves.toBe("done");
  await expect(fetch(baseUrl)).rejects.toThrow();
});

it("closes requests that take longer than the grace period", async () => {
  const { server, response } = await startRequest(() => undefined);
  await closeServer(server, 30);
  await expect(response).rejects.toThrow();
});
