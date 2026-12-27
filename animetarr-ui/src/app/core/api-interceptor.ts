import { HttpErrorResponse, type HttpInterceptorFn } from "@angular/common/http";
import { inject } from "@angular/core";
import { tap } from "rxjs";

import { Session } from "./session";

/**
 * Marks every request as coming from the UI, which other sites can't do, and
 * goes to the sign-in page when the session has ended.
 */
export const apiInterceptor: HttpInterceptorFn = (request, next) => {
  const session = inject(Session);
  return next(request.clone({ setHeaders: { "X-Requested-With": "animetarr" } })).pipe(
    tap({
      error: (error: unknown) => {
        const isExpired = error instanceof HttpErrorResponse && error.status === 401;
        // When signing in, 401 means that the password is wrong.
        if (isExpired && !request.url.startsWith("/auth/")) session.expire();
      },
    })
  );
};
