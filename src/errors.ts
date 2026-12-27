import type { z } from "zod";

export interface HttpErrorOptions extends ErrorOptions {
  /** Tells apart, for the UI, errors that have the same status. */
  code?: string;
  /** Sent along with the message, so only what the user may see. */
  details?: Record<string, unknown>;
}

/** An error whose message is safe to show to the user, with its HTTP status. */
export class HttpError extends Error {
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    readonly status: number,
    message: string,
    { code, details, ...options }: HttpErrorOptions = {}
  ) {
    super(message, options);
    this.name = "HttpError";
    this.code = code;
    this.details = details;
  }
}

export type UpstreamErrorKind =
  | "unreachable"
  | "timeout"
  | "rate-limited"
  /** It answered with an error status. */
  | "status"
  /** It answered, but not with what was expected. */
  | "invalid-response";

const STATUS_BY_KIND: Record<UpstreamErrorKind, number> = {
  unreachable: 502,
  timeout: 504,
  "rate-limited": 503,
  status: 502,
  "invalid-response": 502,
};

/** AniList, TheTVDB or Sonarr did not give a usable answer. */
export class UpstreamError extends HttpError {
  /** The status the service answered with, when it did. */
  readonly upstreamStatus?: number;
  /** The parsed JSON of an error reply. Never log it or send it on as it is. */
  readonly body?: unknown;

  constructor(
    readonly service: string,
    readonly kind: UpstreamErrorKind,
    message: string,
    details: { upstreamStatus?: number; body?: unknown } = {}
  ) {
    super(STATUS_BY_KIND[kind], message);
    this.name = "UpstreamError";
    this.upstreamStatus = details.upstreamStatus;
    this.body = details.body;
  }
}

/**
 * The system code of an error or of what caused it, such as ECONNREFUSED.
 * Unlike the message, it never contains an address or a setting.
 */
export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if ("code" in error && typeof error.code === "string" && /^[A-Z][A-Z0-9_]+$/.test(error.code)) {
    return error.code;
  }
  return errorCode(error.cause);
}

/**
 * Describe an unexpected error for the log. The message is left out because it
 * can quote the data that caused it (JSON and header errors do).
 */
export function describeUnexpected(error: unknown): string {
  if (!(error instanceof Error)) return `Unexpected ${typeof error} thrown`;
  const frames = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
  const code = errorCode(error);
  return [`${error.name}${code ? ` (${code})` : ""}`, ...frames].join("\n");
}

/**
 * Where and how data differs from its schema, without quoting it.
 *
 * @param whole What to call the data itself, when no part of it is to blame.
 */
export function describeIssues(error: z.ZodError, whole: string): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || whole}: ${issue.message}`)
    .join("; ");
}
