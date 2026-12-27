import { createServer, type RequestListener } from "node:http";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { listen, listenOnBlockedPort, stubService } from "../testing/stubServer";
import { type HttpRequest, sendRequest } from "./http";

function send(address: string, request: Partial<HttpRequest> = {}) {
  return sendRequest(address, {
    method: "GET",
    headers: { "X-API-Key": "key" },
    signal: AbortSignal.timeout(2000),
    ...request,
  });
}

const redirect = (status: number, location: string) =>
  ({ status, headers: { location }, text: "" }) as const;

describe("sendRequest", () => {
  it("reaches ports that fetch refuses", async () => {
    const address = await listenOnBlockedPort((_req, res) => res.end("ok"));
    await expect(fetch(address)).rejects.toThrow();
    await expect(send(address)).resolves.toMatchObject({ status: 200, body: "ok" });
  });

  it.each([
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
    ["deflate", deflateSync],
  ])("decompresses %s", async (encoding, compress) => {
    const reply: RequestListener = (_req, res) => {
      res.writeHead(200, { "content-encoding": encoding });
      res.end(compress("葬送のフリーレン"));
    };
    await expect(send(await listen(reply))).resolves.toMatchObject({ body: "葬送のフリーレン" });
  });

  it("does not unpack more than any reply could need", async () => {
    const bomb = gzipSync(Buffer.alloc(65 * 1024 * 1024));
    const address = await listen((_req, res) => {
      res.setHeader("content-encoding", "gzip").end(bomb);
    });
    // What arrived, still compressed.
    expect((await send(address)).body.length).toBeLessThanOrEqual(bomb.length);
  });

  it.each([301, 302, 307, 308])("repeats a POST as it was after a %i", async (status) => {
    const stub = await stubService(({ url }) =>
      url === "/new" ? { json: "added" } : redirect(status, "/new")
    );
    const reply = await send(`${stub.baseUrl}/old`, { method: "POST", body: '{"a":1}' });
    expect(reply).toMatchObject({ status: 200, body: '"added"' });
    expect(stub.requests[1]).toMatchObject({ method: "POST", url: "/new", body: { a: 1 } });
    expect(stub.requests[1].headers["x-api-key"]).toBe("key");
  });

  it("follows a 303 for a GET, but not for a POST", async () => {
    const stub = await stubService(({ url }) =>
      url === "/new" ? { json: 1 } : redirect(303, "/new")
    );
    await expect(send(`${stub.baseUrl}/old`)).resolves.toMatchObject({ status: 200 });
    await expect(
      send(`${stub.baseUrl}/old`, { method: "POST", body: "{}" })
    ).resolves.toMatchObject({ status: 303 });
    expect(stub.requests).toHaveLength(3);
  });

  it("does not follow a redirect to another host", async () => {
    const other = await stubService(() => ({ json: 1 }));
    const location = other.baseUrl.replace("127.0.0.1", "localhost");
    const stub = await stubService(() => redirect(301, location));
    await expect(send(stub.baseUrl)).resolves.toMatchObject({ status: 301 });
    expect(other.requests).toHaveLength(0);
  });

  it("fails at once on a 101 reply that it did not ask for", async () => {
    const server = createServer().on("connection", (socket) => {
      socket.once("data", () => {
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n");
      });
    });
    // A timeout would hide that the promise never settles.
    const { signal } = new AbortController();
    await expect(send(await listen(server), { signal })).rejects.toThrow("without a reply");
  });

  it("gives up on endless redirects", async () => {
    const stub = await stubService(() => redirect(302, "/again"));
    await expect(send(stub.baseUrl)).resolves.toMatchObject({ status: 302 });
    expect(stub.requests).toHaveLength(21);
  });
});
