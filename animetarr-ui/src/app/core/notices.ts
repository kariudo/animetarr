import { inject, Injectable, signal } from "@angular/core";
import { MatSnackBar, type MatSnackBarConfig, type MatSnackBarRef } from "@angular/material/snack-bar";
import { firstValueFrom } from "rxjs";

import { Notice, type NoticeData } from "./notice";

/** For each letter of a message. */
const READING_MS = 60;

/** Short messages at the bottom of the page. */
@Injectable({ providedIn: "root" })
export class Notices {
  private readonly snackBar = inject(MatSnackBar);
  private readonly count = signal(0);

  /** Whether one is shown now. */
  readonly isShowing = this.count.asReadonly();

  info(message: string): void {
    const duration = Math.max(4000, message.length * READING_MS);
    this.show(message, undefined, { duration, politeness: "polite" });
  }

  /**
   * Offer to do something about it. Stays until it is answered, or until
   * something else is to be said.
   *
   * @param duration Only this long, if there is another way to do it later.
   * @returns Whether the user wants that.
   */
  async offer(message: string, action: string, duration?: number): Promise<boolean> {
    const data: NoticeData = { message, action };
    const opened = this.track(this.snackBar.openFromComponent(Notice, { data, duration, politeness: "polite" }));
    return (await firstValueFrom(opened.afterDismissed())).dismissedByAction;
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
    opened.afterDismissed().subscribe(() => this.count.update((count) => count - 1));
    return opened;
  }
}
