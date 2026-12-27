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
    details: { upstreamStatus?: number; body?: unknown; code?: string } = {}
  ) {
    super(STATUS_BY_KIND[kind], message, { code: details.code });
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
 * Make text that came from a user or another service safe to log: control
 * characters, which could forge lines or move a terminal, are written out.
 */
export function printable(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (character) =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

/**
 * Where and how data differs from its schema, without quoting it.
 *
 * @param whole What to call the data itself, when no part of it is to blame.
 */
export function describeIssues(error: z.ZodError, whole: string): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => printable(`${issue.path.join(".") || whole}: ${issue.message}`))
    .join("; ");
}
