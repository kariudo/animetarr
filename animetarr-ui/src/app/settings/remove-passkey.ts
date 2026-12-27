import { Component, inject, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import type { Passkey } from "@api";

import { describeError } from "../core/api-error";
import { Passkeys } from "../core/passkeys";

/** Closes with true once the passkey is removed. */
@Component({
  selector: "app-remove-passkey",
  imports: [MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>Remove “{{ passkey.name }}”?</h2>
    <mat-dialog-content>
      <p>
        It can no longer be used to sign in, and every browser that signed in with it is signed out.
        @if (passkey.isCurrent) {
          <strong>That includes this one,</strong> so you will need the password or another passkey.
        }
      </p>
      <p>Your device or password manager may keep its part, which you can delete there.</p>
      <p class="error" role="alert">{{ error() }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" [mat-dialog-close]="false">Cancel</button>
      <button mat-flat-button type="button" disabledInteractive [disabled]="isBusy()" (click)="remove()">
        Remove
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: "./dialog.scss",
})
export class RemovePasskey {
  private readonly passkeys = inject(Passkeys);
  private readonly dialog = inject<MatDialogRef<RemovePasskey, boolean>>(MatDialogRef);
  protected readonly passkey = inject<Passkey>(MAT_DIALOG_DATA);

  protected readonly isBusy = signal(false);
  protected readonly error = signal("");

  protected async remove(): Promise<void> {
    if (this.isBusy()) return;
    this.isBusy.set(true);
    this.error.set("");
    try {
      await this.passkeys.remove(this.passkey);
      this.dialog.close(true);
    } catch (error) {
      this.error.set(describeError(error).message);
    } finally {
      this.isBusy.set(false);
    }
  }
}
