import { Location } from "@angular/common";
import { ErrorHandler, inject, Injectable } from "@angular/core";
import type { NavigationError } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { Api } from "./api";
import { describeError } from "./api-error";
import { Notices } from "./notices";

/** When the page was last reloaded for a missing part. */
const RELOADED_AT = "reloaded-at";
/** A part that is still missing after this short a time won't appear. */
const RELOAD_INTERVAL_MS = 60_000;

/** A part of the app could not be loaded. */
export class MissingPartError extends Error {}

/** Load a part of the app, for a route. */
export function part<T>(load: () => Promise<T>): Promise<T> {
  return load().catch((cause: unknown) => {
    throw new MissingPartError("A part of the page could not be loaded.", { cause });
  });
}

/**
 * Loads parts of the app when they are needed. Their names change with every
 * version, so after an update a page that is still open can't find them. It is
 * then loaded again, which gets the new version.
 */
@Injectable({ providedIn: "root" })
export class PageParts {
  private readonly api = inject(Api);
  private readonly location = inject(Location);
  private readonly notices = inject(Notices);
  private isRecovering = false;

  /** Undefined if it could not be loaded; then this has dealt with it. */
  async load<T>(load: () => Promise<T>): Promise<T | undefined> {
    try {
      return await part(load);
    } catch {
      await this.recover(this.location.path());
      return undefined;
    }
  }

  /** @param url Where the user was going, or is. */
  async recover(url: string): Promise<void> {
    if (this.isRecovering) return;
    this.isRecovering = true;
    try {
      // Without the server, reloading would lose the page too.
      await firstValueFrom(this.api.version());
      if (this.mayReload()) return this.open(url);
      this.notices.error("A part of Animetarr could not be loaded. Reload the page to try again.");
    } catch (error) {
      this.notices.error(`A part of Animetarr could not be loaded. ${describeError(error).message}`);
    } finally {
      this.isRecovering = false;
    }
    // The router has gone back, but the user will reload to get to this page.
    if (this.location.path() !== url) this.location.replaceState(url);
  }

  /** Not twice in a row, or it would go on forever if the part is really gone. */
  private mayReload(): boolean {
    try {
      const last = Number(sessionStorage.getItem(RELOADED_AT));
      if (Math.abs(Date.now() - last) < RELOAD_INTERVAL_MS) return false;
      sessionStorage.setItem(RELOADED_AT, String(Date.now()));
      return true;
    } catch {
      // Storage is blocked, so there would be no way to tell.
      return false;
    }
  }

  /** A full page load, unlike the router's. */
  open(url: string): void {
    window.location.assign(url);
  }
}

/** For the router. */
export function onNavigationError({ error, url }: NavigationError): void {
  if (error instanceof MissingPartError) void inject(PageParts).recover(url);
  else inject(ErrorHandler).handleError(error);
}
