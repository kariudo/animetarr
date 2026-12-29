import { setTimeout as sleep } from "node:timers/promises";
import type { z } from "zod";

import { describeIssues, errorCode, UpstreamError } from "../errors";
import { sendRequest } from "./http";
import { type Priority, QueueTimeoutError, RateLimiter, type RateLimits } from "./rateLimiter";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;

export interface UpstreamOptions extends Partial<RateLimits> {
  /** Name shown in messages, e.g. "Sonarr". */
  service: string;
  baseUrl: string;
  headers?: Record<string, string>;
  /** Limit for one request, including reading the reply. */
  timeoutMs: number;
  /** Wait this long before a retry when the service doesn't say. */
  retryDelayMs?: number;
  /** Fail instead of retrying when the service asks for a longer wait. */
  maxRetryAfterMs?: number;
  /** Called with the outcome of every request that was not cancelled. */
  onResult?: (error?: UpstreamError) => void;
}

export interface UpstreamRequest {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
  /**
   * Whether sending it twice is harmless, so it can be repeated once after a
   * dropped connection or a server error. Defaults to GETs only.
   */
  repeatable?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  priority?: Priority;
  /** An error with this status is an answer, and not a problem of the service. */
  expectedStatus?: number;
  /** Leave the outcome out of the status, because nobody needs the answer yet. */
  isUnreported?: boolean;
}

/**
 * The one way to call another service: every request has a timeout, a checked
 * status and JSON that is still `unknown`, and stays within the service's limits.
 */
export class UpstreamClient {
  readonly service: string;
  private readonly limiter: RateLimiter;
  /** Until when the log already says that requests wait. */
  private loggedUntil = 0;

  constructor(private readonly options: UpstreamOptions) {
    this.service = options.service;
    this.limiter = new RateLimiter({ ...options, maxConcurrent: options.maxConcurrent ?? Infinity });
  }

  /** @throws UpstreamError unless the reply has a 2xx status and valid JSON. */
  async request(path: string, request: UpstreamRequest = {}): Promise<unknown> {
    return (await this.exchange(path, request)).body;
  }

  /**
   * Get something only if it is not the version that is already there.
   *
   * @returns Undefined if it has not changed.
   */
  async requestIfChanged(
    path: string,
    etag: string | undefined,
    signal?: AbortSignal
  ): Promise<{ body: unknown; etag?: string } | undefined> {
    const headers: Record<string, string> = etag === undefined ? {} : { "If-None-Match": etag };
    const reply = await this.exchange(path, { headers, signal }, etag !== undefined);
    return reply.status === 304 ? undefined : { body: reply.body, etag: reply.etag };
  }

  private async exchange(
    path: string,
    request: UpstreamRequest,
    allowUnchanged = false
  ): Promise<Reply> {
    const report = request.isUnreported ? undefined : this.options.onResult;
    try {
      const reply = await this.attempt(path, request, allowUnchanged);
      report?.();
      return reply;
    } catch (error) {
      if (error instanceof UpstreamError) {
        const isExpected =
          request.expectedStatus !== undefined && error.upstreamStatus === request.expectedStatus;
        report?.(isExpected ? undefined : error);
      }
      throw error;
    }
  }

  private async attempt(
    path: string,
    request: UpstreamRequest,
    allowUnchanged: boolean
  ): Promise<Reply> {
    const { retryDelayMs = RETRY_DELAY_MS, maxRetryAfterMs = 60_000 } = this.options;
    for (let attempt = 1; ; attempt++) {
      let reply: Reply;
      try {
        reply = await this.limiter.run(() => this.sendOrRepeat(path, request), request);
      } catch (error) {
        if (error instanceof QueueTimeoutError) {
          throw this.error("rate-limited", "is receiving too many requests. Try again in a minute");
        }
        throw error;
      }

      if (reply.status === 429) {
        const wait = reply.retryAfterMs ?? retryDelayMs * 2 ** (attempt - 1);
        // Hold back every request, not just this one.
        this.limiter.pause(Math.min(wait, maxRetryAfterMs));
        // Nothing is deleted at a later time than the user expects.
        const canWait = request.method !== "DELETE" && wait <= maxRetryAfterMs;
        if (attempt < MAX_ATTEMPTS && canWait) {
          this.logWait(wait);
          continue;
        }
        throw this.error("rate-limited", "is limiting requests. Try again in a minute", reply);
      }
      if (reply.status === 304 && allowUnchanged) return reply;
      if (reply.status < 200 || reply.status > 299) {
        throw this.error("status", `answered with an error (HTTP ${reply.status})`, reply);
      }
      if (!reply.isJson) {
        throw this.error("invalid-response", "sent a reply that is not valid JSON", reply);
      }
      return reply;
    }
  }

  /** Once, although every request that was under way is told to wait. */
  private logWait(ms: number): void {
    const now = performance.now();
    if (now < this.loggedUntil) return;
    this.loggedUntil = now + ms;
    console.warn(`${this.service} is limiting requests. Waiting ${Math.ceil(ms / 1000)} s before the next one.`);
  }

  /** Check a reply against its schema. */
  parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      console.warn(`Unexpected reply from ${this.service}: ${describeIssues(result.error, "reply")}`);
      throw this.unexpectedReply();
    }
    return result.data;
  }

  /**
   * Check the items of a list one by one, logging and leaving out bad ones. If
   * none are usable the reply is wrong as a whole, not empty.
   */
  parseItems<T>(schema: z.ZodType<T>, items: unknown[], what: string): T[] {
    const valid: T[] = [];
    for (const [index, item] of items.entries()) {
      const result = schema.safeParse(item);
      if (result.success) {
        valid.push(result.data);
      } else {
        console.warn(
          `Skipping ${what} ${index + 1} of ${items.length} from ${this.service}: ${describeIssues(result.error, "reply")}`
        );
      }
    }
    if (items.length > 0 && valid.length === 0) throw this.unexpectedReply();
    return valid;
  }

  private unexpectedReply(): UpstreamError {
    const error = this.error("invalid-response", "sent an unexpected reply");
    this.options.onResult?.(error);
    return error;
  }

  /**
   * Send a request, and once more if that is harmless and it failed in a way
   * that may pass. It keeps its turn while it waits, so that an outage is
   * noticed before every waiting request has been tried.
   */
  private async sendOrRepeat(path: string, request: UpstreamRequest): Promise<Reply> {
    if (request.repeatable ?? (request.method ?? "GET") === "GET") {
      try {
        const reply = await this.send(path, request);
        if (![500, 502, 503, 504].includes(reply.status)) return reply;
      } catch (error) {
        if (!(error instanceof UpstreamError && error.kind === "unreachable")) throw error;
      }
      await sleep(this.options.retryDelayMs ?? RETRY_DELAY_MS, undefined, {
        signal: request.signal,
      });
    }
    return this.send(path, request);
  }

  private async send(path: string, request: UpstreamRequest): Promise<Reply> {
    const timeoutMs = request.timeoutMs ?? this.options.timeoutMs;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    try {
      const reply = await sendRequest(this.options.baseUrl + path, {
        method: request.method ?? "GET",
        headers: {
          Accept: "application/json",
          ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
          ...this.options.headers,
          ...request.headers,
        },
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: request.signal
          ? AbortSignal.any([timeout.signal, request.signal])
          : timeout.signal,
      });
      return {
        status: reply.status,
        retryAfterMs: parseRetryAfter(reply.retryAfter),
        etag: reply.etag,
        ...parseJson(reply.body),
      };
    } catch (error) {
      request.signal?.throwIfAborted();
      if (timeout.signal.aborted) {
        throw this.error("timeout", `did not answer within ${timeoutMs / 1000} seconds`);
      }
      const code = errorCode(error);
      throw this.error("unreachable", `could not be reached${code ? ` (${code})` : ""}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private error(kind: UpstreamError["kind"], problem: string, reply?: Reply): UpstreamError {
    return new UpstreamError(this.service, kind, `${this.service} ${problem}.`, {
      upstreamStatus: reply?.status,
      body: reply?.body,
    });
  }
}

interface Reply {
  status: number;
  retryAfterMs?: number;
  etag?: string;
  isJson: boolean;
  body: unknown;
}

function parseJson(text: string): { isJson: boolean; body: unknown } {
  try {
    const body: unknown = JSON.parse(text);
    return { isJson: true, body };
  } catch {
    return { isJson: false, body: undefined };
  }
}

/** Retry-After is either a number of seconds or a date. */
export function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
