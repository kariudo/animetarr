import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatIconModule } from "@angular/material/icon";
import { MatInputModule } from "@angular/material/input";
import { Router } from "@angular/router";

import { describeError } from "../core/api-error";
import { IS_FRAMED } from "../core/framed";
import { describePasskeyError, Passkeys, type PasskeySupport } from "../core/passkeys";
import { Session } from "../core/session";
import { Wordmark } from "../shell/wordmark";

/** When to ask again whether passkeys can be used, for as long as that fails. */
const RETRY_MS = [2_000, 10_000, 30_000];

@Component({
  selector: "app-login",
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    Wordmark,
  ],
  templateUrl: "./login.html",
  styleUrl: "./login.scss",
  host: { "(document:visibilitychange)": "checkOtherTabs()", "(window:focus)": "checkOtherTabs()" },
})
export class Login {
  private readonly session = inject(Session);
  private readonly passkeys = inject(Passkeys);
  private readonly router = inject(Router);
  private readonly isFramed = inject(IS_FRAMED);

  /** From the URL: where to go afterwards. */
  readonly returnUrl = input<string>();

  protected readonly password = signal("");
  protected readonly remember = signal(false);
  protected readonly isVisible = signal(false);
  protected readonly busyWith = signal<"password" | "passkey" | undefined>(undefined);
  protected readonly isBusy = computed(() => this.busyWith() !== undefined);
  protected readonly passkeySupport = signal<PasskeySupport>("unsupported");
  protected readonly error = signal("");
  /** The error is about the password, not about a passkey. */
  protected readonly isPasswordRefused = signal(false);
  /** The browser keeps no cookie in this frame, but would in a tab. */
  protected readonly needsOwnTab = signal(false);
  protected readonly notice = computed(() =>
    this.session.hasExpired() && !this.error() ? "Your session has ended. Sign in again." : ""
  );

  private retry?: ReturnType<typeof setTimeout>;
  private isGone = false;

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>("field");

  constructor() {
    // Also when the session has just expired: there is nothing else to do here.
    afterNextRender(() => this.field().nativeElement.focus());
    void this.findPasskeys();
    inject(DestroyRef).onDestroy(() => {
      this.isGone = true;
      clearTimeout(this.retry);
      this.passkeys.cancel();
    });
  }

  protected async signIn(): Promise<void> {
    if (this.isBusy()) return;
    if (!this.password()) {
      this.fail("Enter the password.");
      return;
    }
    this.start("password");
    try {
      if (await this.session.signIn(this.password(), this.remember())) {
        await this.router.navigateByUrl(this.destination());
      } else {
        this.refuseCookie("The password is right");
      }
    } catch (error) {
      this.fail(describeError(error).message);
    } finally {
      this.busyWith.set(undefined);
    }
  }

  protected async signInWithPasskey(): Promise<void> {
    if (this.isBusy()) return;
    this.start("passkey");
    try {
      if (await this.passkeys.signIn(this.remember())) {
        await this.router.navigateByUrl(this.destination());
      } else {
        this.refuseCookie("The passkey is right");
      }
    } catch (error) {
      // The focus stays on the button, to try again.
      this.error.set(describePasskeyError(error, "get"));
    } finally {
      this.busyWith.set(undefined);
    }
  }

  /** Go on if the user has signed in in another tab, as a frame suggests. */
  protected async checkOtherTabs(): Promise<void> {
    if (this.isBusy() || document.visibilityState !== "visible") return;
    try {
      if (await this.session.isSignedInElsewhere()) await this.router.navigateByUrl(this.destination());
    } catch {
      // The server can't be reached, which signing in here will say.
    }
  }

  /** @param failures How often it has failed. There is still the password meanwhile. */
  private async findPasskeys(failures = 0): Promise<void> {
    try {
      this.passkeySupport.set(await this.passkeys.signInSupport());
    } catch {
      const delay = RETRY_MS.at(failures);
      if (delay === undefined || this.isGone) return;
      this.retry = setTimeout(() => void this.findPasskeys(failures + 1), delay);
    }
  }

  private start(way: "password" | "passkey"): void {
    this.busyWith.set(way);
    this.error.set("");
    this.isPasswordRefused.set(false);
    this.needsOwnTab.set(false);
  }

  private refuseCookie(success: string): void {
    this.needsOwnTab.set(this.isFramed);
    this.fail(
      this.isFramed
        ? `${success}, but your browser doesn't keep you signed in here, because Animetarr is shown inside a page of another site.`
        : `${success}, but your browser did not keep the sign-in cookie. Allow cookies for this address.`
    );
  }

  private fail(message: string): void {
    this.error.set(message);
    this.isPasswordRefused.set(true);
    const field = this.field().nativeElement;
    field.focus();
    field.select();
  }

  /** Only a path in this app. The router can't leave it, but could fail. */
  protected destination(): string {
    const url = this.returnUrl();
    return url !== undefined && /^\/(dashboard\/|settings$)/.test(url) ? url : "/";
  }
}
