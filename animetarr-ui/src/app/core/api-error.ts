import { HttpErrorResponse } from "@angular/common/http";

export interface ApiError {
  /** False if there was no answer, or if something else sent it, such as a proxy. */
  isFromServer: boolean;
  /** 0 if there was no answer. */
  status: number;
  /** For the user. */
  message: string;
  /** Tells apart errors that have the same status; see `ApiErrorBody`. */
  code?: string;
  /** The rest of what the server said, which depends on the code. */
  details?: Record<string, unknown>;
}

/** What to tell the user about a request that failed. */
export function describeError(error: unknown): ApiError {
  // The error of a resource is wrapped when it isn't an Error itself.
  if (error instanceof Error && error.cause !== undefined) return describeError(error.cause);
  if (!(error instanceof HttpErrorResponse)) {
    return { isFromServer: false, status: 0, message: "Something went wrong in this page. Reload it to try again." };
  }
  const { status } = error;
  const body: unknown = error.error;
  if (body instanceof DOMException && body.name === "TimeoutError") {
    return { isFromServer: false, status: 0, message: "Animetarr took too long to answer." };
  }
  if (status === 0) {
    return { isFromServer: false, status, message: "Animetarr can't be reached. Is it running, and are you online?" };
  }
  if (status >= 400 && typeof body === "object" && body !== null && "message" in body) {
    const { message, code, ...details }: { message: unknown; code?: unknown } = body;
    if (typeof message === "string") {
      return {
        isFromServer: true,
        status,
        message,
        code: typeof code === "string" ? code : undefined,
        details,
      };
    }
  }
  // Not from Animetarr itself, but for example from a proxy.
  return { isFromServer: false, status, message: `The server did not give a usable answer (HTTP ${status}).` };
}

/** Whether the request may have done its work even though it failed. */
export function isOutcomeUnknown({ isFromServer, status, code }: ApiError): boolean {
  if (isFromServer) return code === "outcome-unknown";
  // A proxy that refuses a request (4xx) has not passed it on.
  return status < 400 || status >= 500;
}
