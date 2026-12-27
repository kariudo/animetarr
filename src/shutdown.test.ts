import { createServer, type RequestListener } from "node:http";
import { expect, it, onTestFinished, vi } from "vitest";

import { openDatabase } from "./services/db";
import { closeServer, shutDownOnSignal } from "./shutdown";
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

it("closes the database after the last request, then exits", async () => {
  const db = openDatabase(":memory:");
  const { server, response } = await startRequest((_req, res) => {
    setTimeout(() => {
      db.exec("INSERT INTO kv VALUES ('late', '1', 0, NULL)");
      res.end("saved");
    }, 50);
  });
  // Catch the handlers and the exit code instead of ending the test run.
  const on = vi.spyOn(process, "on").mockReturnThis();
  const exit = vi.spyOn(process, "exit").mockImplementation(vi.fn<typeof process.exit>());
  onTestFinished(() => void vi.restoreAllMocks());
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  shutDownOnSignal(server, () => db.close());
  const stop = on.mock.calls.find(([name]) => name === "SIGTERM")?.[1];
  stop?.("SIGTERM");
  expect(db.isOpen).toBe(true);
  await expect(response).resolves.toBe("saved");
  await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(0));
  expect(db.isOpen).toBe(false);
});
