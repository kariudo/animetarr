// Upstream requests are sent with node:http(s) because the built-in fetch
// refuses a list of ports (10080, 6000 and others) that Sonarr may well use.
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { promisify } from "node:util";
import { brotliDecompress, unzip, type ZlibOptions } from "node:zlib";

const unpackBrotli = promisify<Buffer, ZlibOptions, Buffer>(brotliDecompress);
const unpack = promisify<Buffer, ZlibOptions, Buffer>(unzip);

const MAX_REDIRECTS = 20;
/** More than any reply that is expected, so that a wrong one can't fill the memory. */
const MAX_BYTES = 64 * 1024 * 1024;

export interface HttpRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  headers: Record<string, string>;
  body?: string;
  /** Ends the request, wherever it has got to, including reading the reply. */
  signal: AbortSignal;
}

export interface HttpReply {
  status: number;
  retryAfter?: string;
  etag?: string;
  body: string;
}

/**
 * Send a request and read the whole reply.
 *
 * Redirects are followed within the same host, with the same method and body.
 * Any other redirect is returned as it is, since following it would hand the
 * API key to another server or turn the request into a different one.
 */
export async function sendRequest(address: string, request: HttpRequest): Promise<HttpReply> {
  let url = new URL(address);
  for (let redirects = 0; ; redirects++) {
    const response = await open(url, request);
    const data = await readAll(response);
    const status = response.statusCode ?? 0;
    const next = redirectTarget(url, status, response.headers.location, request.method);
    if (next && redirects < MAX_REDIRECTS) {
      url = next;
      continue;
    }
    return {
      status,
      retryAfter: response.headers["retry-after"],
      etag: response.headers.etag,
      body: await decode(data, response.headers["content-encoding"]),
    };
  }
}

function open(url: URL, { method, headers, body, signal }: HttpRequest): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const options = {
      method,
      headers: { "User-Agent": "node", "Accept-Encoding": "gzip, br", ...headers },
      signal,
    };
    send(url, options, resolve)
      .on("error", reject)
      // Without a reply or an error, such as after a 101 that nobody asked for.
      // Once either has arrived, this changes nothing.
      .on("close", () => reject(new Error("The connection closed without a reply.")))
      .end(body);
  });
}

async function readAll(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    if (!(chunk instanceof Buffer)) continue;
    size += chunk.length;
    // Leaving the loop also closes the connection.
    if (size > MAX_BYTES) throw new Error("The reply is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function redirectTarget(
  from: URL,
  status: number,
  location: string | undefined,
  method: string
): URL | undefined {
  // A 303 asks for a GET, whatever the request was.
  const follow = [301, 302, 307, 308].includes(status) || (status === 303 && method === "GET");
  if (!follow || !location) return undefined;
  const to = URL.parse(location, from.href);
  if (to?.hostname !== from.hostname) return undefined;
  // Never go from https to http, which would expose the API key.
  return to.protocol === "https:" || to.protocol === from.protocol ? to : undefined;
}

async function decode(data: Buffer, encoding = ""): Promise<string> {
  if (data.length === 0) return "";
  // Also what a small compressed reply may unpack to.
  const options = { maxOutputLength: MAX_BYTES };
  try {
    switch (encoding.toLowerCase()) {
      case "br":
        return (await unpackBrotli(data, options)).toString();
      case "gzip":
      case "x-gzip":
      case "deflate":
        return (await unpack(data, options)).toString();
    }
  } catch {
    // Not compressed as claimed; the caller finds out that it isn't JSON.
  }
  return data.toString();
}
