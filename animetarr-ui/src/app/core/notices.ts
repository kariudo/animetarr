import { inject, Injectable, signal } from "@angular/core";
import { MatSnackBar, type MatSnackBarConfig } from "@angular/material/snack-bar";

/** Short messages at the bottom of the page. */
@Injectable({ providedIn: "root" })
export class Notices {
  private readonly snackBar = inject(MatSnackBar);
  private readonly count = signal(0);

  /** Whether one is shown now. */
  readonly isShowing = this.count.asReadonly();

  info(message: string): void {
    this.show(message, undefined, { duration: 4000, politeness: "polite" });
  }

  /** Stays until it is dismissed. */
  error(message: string): void {
    this.show(message, "Dismiss", { politeness: "assertive", panelClass: "error-notice" });
  }

  private show(message: string, action: string | undefined, config: MatSnackBarConfig): void {
    const opened = this.snackBar.open(message, action, config);
    // The next one appears before the last one has gone.
    this.count.update((count) => count + 1);
    opened.afterDismissed().subscribe(() => this.count.update((count) => count - 1));
  }
}
