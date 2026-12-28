import { DestroyRef, inject, Injectable, signal } from "@angular/core";
import { MatSnackBar, type MatSnackBarConfig, type MatSnackBarRef } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";

import { Notice, type NoticeData } from "./notice";

/** For each letter of a message. */
const READING_MS = 60;

/** Short messages at the bottom of the page. */
@Injectable({ providedIn: "root" })
export class Notices {
  private readonly snackBar = inject(MatSnackBar);
  private readonly destroyRef = inject(DestroyRef);
  private readonly count = signal(0);
  /** Resume the offers that something else has covered. */
  private readonly covered: (() => void)[] = [];

  /** Whether one is shown now. */
  readonly isShowing = this.count.asReadonly();

  info(message: string): void {
    const duration = Math.max(4000, message.length * READING_MS);
    this.show(message, undefined, { duration, politeness: "polite" });
  }

  /**
   * Offer to do something about it for a while. It ends early if something else
   * is to be said, so there has to be another way to do it later.
   *
   * @returns Whether the user wants that.
   */
  async offerBriefly(message: string, action: string, duration: number): Promise<boolean> {
    return (await this.ask(message, action, duration)) === "accepted";
  }

  /**
   * Offer to do something about it. Stays until it is answered. Anything else
   * that is to be said comes first, and then this comes back.
   *
   * @param isOpen Whether it still makes sense to offer it, which can change meanwhile.
   * @returns Whether the user wants that.
   */
  async offer(message: string, action: string, isOpen: () => boolean): Promise<boolean> {
    while (isOpen()) {
      const answer = await this.ask(message, action);
      if (this.destroyRef.destroyed) return false;
      if (answer !== "covered") return answer === "accepted";
      if (this.count() > 0) await new Promise<void>((resolve) => this.covered.push(resolve));
    }
    // This one is not shown, so it is the turn of the one before.
    if (this.count() === 0) this.covered.pop()?.();
    return false;
  }

  private async ask(message: string, action: string, duration?: number): Promise<"accepted" | "declined" | "covered"> {
    let isDeclined = false;
    const data: NoticeData = {
      message,
      action,
      decline: () => {
        isDeclined = true;
        opened.dismiss();
      },
    };
    const opened = this.track(this.snackBar.openFromComponent(Notice, { data, duration, politeness: "polite" }));
    if ((await firstValueFrom(opened.afterDismissed())).dismissedByAction) return "accepted";
    return isDeclined ? "declined" : "covered";
  }

  /** Stays until it is dismissed. */
  error(message: string): void {
    this.show(message, "Dismiss", { politeness: "assertive", panelClass: "error-notice" });
  }

  private show(message: string, action: string | undefined, config: MatSnackBarConfig): void {
    this.track(this.snackBar.open(message, action, config));
  }

  private track<T>(opened: MatSnackBarRef<T>): MatSnackBarRef<T> {
    // The next one appears before the last one has gone.
    this.count.update((count) => count + 1);
    opened.afterDismissed().subscribe(() => {
      this.count.update((count) => count - 1);
      if (this.count() === 0) this.covered.pop()?.();
    });
    return opened;
  }
}
