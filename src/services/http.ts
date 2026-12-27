// Upstream requests are sent with node:http(s) because the built-in fetch
// refuses a list of ports (10080, 6000 and others) that Sonarr may well use.
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { brotliDecompress, unzip } from "node:zlib";

const MAX_REDIRECTS = 20;

export interface HttpRequest {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  /** Ends the request, wherever it has got to, including reading the reply. */
  signal: AbortSignal;
}

export interface HttpReply {
  status: number;
  retryAfter?: string;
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
    const data = await buffer(response);
    const status = response.statusCode ?? 0;
    const next = redirectTarget(url, status, response.headers.location, request.method);
    if (next && redirects < MAX_REDIRECTS) {
      url = next;
      continue;
    }
    return {
      status,
      retryAfter: response.headers["retry-after"],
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
  try {
    switch (encoding.toLowerCase()) {
      case "br":
        return (await promisify(brotliDecompress)(data)).toString();
      case "gzip":
      case "x-gzip":
      case "deflate":
        return (await promisify(unzip)(data)).toString();
    }
  } catch {
    // Not compressed as claimed; the caller finds out that it isn't JSON.
  }
  return data.toString();
}
