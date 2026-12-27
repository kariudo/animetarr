import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { onTestFinished } from "vitest";

export interface ReceivedRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  /** The parsed JSON body, if there is one. */
  body: unknown;
}

/** A reply: a status and JSON, raw text, or "stall" to never answer. */
export type StubReply =
  | { status?: number; headers?: Record<string, string>; json: unknown }
  | { status?: number; headers?: Record<string, string>; text: string }
  | "stall";

/** Listen until the test ends, on any free local port unless one is given. */
export async function listen(handler: RequestListener | Server, port = 0): Promise<string> {
  const server = typeof handler === "function" ? createServer(handler) : handler;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", resolve);
  });
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port.");
  return `http://127.0.0.1:${address.port}`;
}

/** Listen on a port that fetch refuses to connect to. */
export async function listenOnBlockedPort(handler: RequestListener): Promise<string> {
  for (const port of [10080, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697]) {
    try {
      return await listen(handler, port);
    } catch {
      // In use, so try the next one.
    }
  }
  throw new Error("No blocked port is free.");
}

/** Stands in for an upstream service and records what it was sent. */
export async function stubService(
  respond: (request: ReceivedRequest, count: number) => StubReply | Promise<StubReply>
): Promise<{ baseUrl: string; requests: ReceivedRequest[] }> {
  const requests: ReceivedRequest[] = [];
  const handle = async (req: IncomingMessage) => {
    let text = "";
    for await (const chunk of req) text += String(chunk);
    const body: unknown = text ? JSON.parse(text) : undefined;
    const request = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
    requests.push(request);
    return respond(request, requests.length);
  };
  const baseUrl = await listen((req, res) => {
    void handle(req).then((reply) => {
      if (reply === "stall") return;
      res.writeHead(reply.status ?? 200, reply.headers);
      res.end("text" in reply ? reply.text : JSON.stringify(reply.json));
    });
  });
  return { baseUrl, requests };
}

/** An address where nothing listens. */
export async function unusedAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") throw new Error("No port.");
  return `http://127.0.0.1:${address.port}`;
}
