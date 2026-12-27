import { HttpErrorResponse } from "@angular/common/http";

export interface ApiError {
  /** 0 if there was no answer. */
  status: number;
  /** For the user. */
  message: string;
}

/** What to tell the user about a request that failed. */
export function describeError(error: unknown): ApiError {
  // The error of a resource is wrapped when it isn't an Error itself.
  if (error instanceof Error && error.cause !== undefined) return describeError(error.cause);
  if (!(error instanceof HttpErrorResponse)) {
    return { status: 0, message: "Something went wrong in this page. Reload it to try again." };
  }
  const { status } = error;
  if (status === 0) {
    return { status, message: "Animetarr can't be reached. Is it running, and are you online?" };
  }
  const body: unknown = error.error;
  if (typeof body === "object" && body !== null && "message" in body) {
    if (typeof body.message === "string") return { status, message: body.message };
  }
  // Not from Animetarr itself, but for example from a proxy.
  return { status, message: `The server did not give a usable answer (HTTP ${status}).` };
}
