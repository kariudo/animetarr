import { Component, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import type { Passkey } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";

@Component({
  selector: "app-rename-passkey",
  imports: [FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>Rename the passkey</h2>
    <form novalidate (ngSubmit)="rename()">
      <mat-dialog-content>
        <mat-form-field appearance="outline" subscriptSizing="dynamic">
          <mat-label>Name</mat-label>
          <input
            matInput
            name="name"
            autocomplete="off"
            required
            maxlength="60"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
        </mat-form-field>
        <p class="error" role="alert">{{ error() }}</p>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button mat-dialog-close type="button">Cancel</button>
        <button mat-flat-button type="submit" disabledInteractive [disabled]="isBusy()">Rename</button>
      </mat-dialog-actions>
    </form>
  `,
  styleUrl: "./dialog.scss",
})
export class RenamePasskey {
  private readonly api = inject(Api);
  private readonly dialog = inject<MatDialogRef<RenamePasskey>>(MatDialogRef);
  private readonly passkey = inject<Passkey>(MAT_DIALOG_DATA);

  protected readonly name = signal(this.passkey.name);
  protected readonly isBusy = signal(false);
  protected readonly error = signal("");

  protected async rename(): Promise<void> {
    if (this.isBusy()) return;
    const name = this.name().trim();
    if (!name) {
      this.error.set("Enter a name.");
      return;
    }
    this.isBusy.set(true);
    try {
      await firstValueFrom(this.api.renamePasskey(this.passkey.id, { name }));
      this.dialog.close();
    } catch (error) {
      this.error.set(describeError(error).message);
    } finally {
      this.isBusy.set(false);
    }
  }
}
