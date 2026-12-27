import { inject } from "@angular/core";
import { type CanActivateFn, Router } from "@angular/router";

import { Session } from "./session";

export const needsSignIn: CanActivateFn = async (_route, { url }) => {
  const session = inject(Session);
  const router = inject(Router);
  try {
    return (await session.isSignedIn()) || router.createUrlTree(["/login"], { queryParams: { returnUrl: url } });
  } catch {
    // The server can't be reached. The page says so, and offers to try again.
    return true;
  }
};

export const skipIfSignedIn: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);
  try {
    return !(await session.isSignedIn()) || router.createUrlTree(["/"]);
  } catch {
    return true;
  }
};
