import { inject, Injectable, Injector, signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { Router } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { Api } from "./api";

/**
 * Whether this browser is signed in. The session itself is a cookie that only
 * the server can read, so this is no more than what it last said.
 */
@Injectable({ providedIn: "root" })
export class Session {
  // Not injected at once: the interceptor of its own requests needs this.
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly dialog = inject(MatDialog);

  /** Undefined until the server has been asked. */
  readonly signedIn = signal<boolean | undefined>(undefined);
  /** The session ended by itself, which the sign-in page explains. */
  readonly hasExpired = signal(false);

  /** @throws if the server can't be asked. */
  async isSignedIn(): Promise<boolean> {
    let signedIn = this.signedIn();
    if (signedIn === undefined) {
      signedIn = (await firstValueFrom(this.api.session())).signedIn;
      this.signedIn.set(signedIn);
    }
    return signedIn;
  }

  /**
   * @throws if the server refuses it.
   * @returns Whether the browser kept the cookie.
   */
  async signIn(password: string, remember: boolean): Promise<boolean> {
    await firstValueFrom(this.api.signIn({ password, remember }));
    return this.refresh();
  }

  /** Ask again, e.g. after signing in some other way. */
  async refresh(): Promise<boolean> {
    this.signedIn.set(undefined);
    const signedIn = await this.isSignedIn();
    if (signedIn) this.hasExpired.set(false);
    return signedIn;
  }

  /**
   * Whether this browser has been signed in elsewhere, such as in another tab,
   * since the sign-in page was opened.
   */
  async isSignedInElsewhere(): Promise<boolean> {
    const { signedIn } = await firstValueFrom(this.api.session());
    if (signedIn) {
      this.signedIn.set(true);
      this.hasExpired.set(false);
    }
    return signedIn;
  }

  /** @throws if the server can't be reached, since the session then goes on. */
  async signOut(): Promise<void> {
    await firstValueFrom(this.api.signOut());
    this.signedIn.set(false);
    this.dialog.closeAll();
  }

  /** The server no longer knows the session. */
  expire(): void {
    // Several requests may find out at the same time.
    if (this.signedIn() === false) return;
    this.hasExpired.set(this.signedIn() === true);
    this.signedIn.set(false);
    this.dialog.closeAll();
    void this.router.navigate(["/login"], { queryParams: { returnUrl: this.router.url } });
  }

  private get api(): Api {
    return this.injector.get(Api);
  }
}
