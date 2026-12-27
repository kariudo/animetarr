import { afterNextRender, Component, computed, type ElementRef, inject, input, signal, viewChild } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatIconModule } from "@angular/material/icon";
import { MatInputModule } from "@angular/material/input";
import { Router } from "@angular/router";

import { describeError } from "../core/api-error";
import { IS_FRAMED } from "../core/framed";
import { Session } from "../core/session";
import { Wordmark } from "../shell/wordmark";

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
})
export class Login {
  private readonly session = inject(Session);
  private readonly router = inject(Router);
  private readonly isFramed = inject(IS_FRAMED);

  /** From the URL: where to go afterwards. */
  readonly returnUrl = input<string>();

  protected readonly password = signal("");
  protected readonly remember = signal(false);
  protected readonly isVisible = signal(false);
  protected readonly isBusy = signal(false);
  protected readonly error = signal("");
  /** The browser keeps no cookie in this frame, but would in a tab. */
  protected readonly needsOwnTab = signal(false);
  protected readonly notice = computed(() =>
    this.session.hasExpired() && !this.error() ? "Your session has ended. Sign in again." : ""
  );

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>("field");

  constructor() {
    // Also when the session has just expired: there is nothing else to do here.
    afterNextRender(() => this.field().nativeElement.focus());
  }

  protected async signIn(): Promise<void> {
    if (this.isBusy()) return;
    if (!this.password()) {
      this.fail("Enter the password.");
      return;
    }
    this.isBusy.set(true);
    this.error.set("");
    this.needsOwnTab.set(false);
    try {
      if (await this.session.signIn(this.password(), this.remember())) {
        await this.router.navigateByUrl(this.destination());
      } else {
        this.needsOwnTab.set(this.isFramed);
        this.fail(
          this.isFramed
            ? "The password is right, but your browser doesn't keep you signed in here, because Animetarr is shown inside a page of another site."
            : "The password is right, but your browser did not keep the sign-in cookie. Allow cookies for this address."
        );
      }
    } catch (error) {
      this.fail(describeError(error).message);
    } finally {
      this.isBusy.set(false);
    }
  }

  private fail(message: string): void {
    this.error.set(message);
    const field = this.field().nativeElement;
    field.focus();
    field.select();
  }

  /** Only a path in this app. The router can't leave it, but could fail. */
  protected destination(): string {
    const url = this.returnUrl();
    return url !== undefined && /^\/dashboard\//.test(url) ? url : "/";
  }
}
