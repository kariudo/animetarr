import { HttpErrorResponse } from "@angular/common/http";
import { Component, DestroyRef, type ElementRef, inject, signal, viewChild } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import type { Passkey } from "@api";

import { describePasskeyError, Passkeys } from "../core/passkeys";

/** Asks for a name and the password. Closes with the new passkey, if there is one. */
@Component({
  selector: "app-add-passkey",
  imports: [FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>Add a passkey</h2>
    <form novalidate (ngSubmit)="add()">
      <mat-dialog-content>
        <mat-form-field appearance="outline" subscriptSizing="dynamic">
          <mat-label>Name</mat-label>
          <input
            #nameField
            matInput
            name="name"
            autocomplete="off"
            required
            maxlength="60"
            [ngModel]="name()"
            (ngModelChange)="name.set($event)"
          />
          <mat-hint>To tell your passkeys apart, such as the device</mat-hint>
        </mat-form-field>
        <mat-form-field appearance="outline" subscriptSizing="dynamic">
          <mat-label>Password of Animetarr</mat-label>
          <input
            #passwordField
            matInput
            name="password"
            type="password"
            autocomplete="current-password"
            required
            cdkFocusInitial
            aria-describedby="add-passkey-why"
            [ngModel]="password()"
            (ngModelChange)="password.set($event)"
          />
        </mat-form-field>
        <p id="add-passkey-why">
          A passkey can sign in by itself, so the password makes sure that it is you who adds it. Next, your
          browser asks where to keep it.
        </p>
        <p class="error" role="alert">{{ error() }}</p>
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button mat-dialog-close type="button">Cancel</button>
        <button mat-flat-button type="submit" disabledInteractive [disabled]="isBusy()">
          {{ isBusy() ? "Waiting for your browser…" : "Continue" }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
  styleUrl: "./dialog.scss",
})
export class AddPasskey {
  private readonly passkeys = inject(Passkeys);
  private readonly dialog = inject<MatDialogRef<AddPasskey, Passkey>>(MatDialogRef);
  private readonly nameField = viewChild.required<ElementRef<HTMLInputElement>>("nameField");
  private readonly passwordField = viewChild.required<ElementRef<HTMLInputElement>>("passwordField");

  protected readonly name = signal(suggestName(navigator.userAgent));
  protected readonly password = signal("");
  protected readonly isBusy = signal(false);
  protected readonly error = signal("");

  constructor() {
    inject(DestroyRef).onDestroy(() => this.passkeys.cancel());
  }

  protected async add(): Promise<void> {
    if (this.isBusy()) return;
    if (!this.name().trim() || !this.password()) {
      const isNamed = this.name().trim() !== "";
      this.error.set(isNamed ? "Enter the password." : "Enter a name.");
      (isNamed ? this.passwordField() : this.nameField()).nativeElement.focus();
      return;
    }
    this.isBusy.set(true);
    this.error.set("");
    try {
      this.dialog.close(await this.passkeys.add(this.name().trim(), this.password()));
    } catch (error) {
      this.error.set(describePasskeyError(error, "create"));
      if (error instanceof HttpErrorResponse) this.passwordField().nativeElement.select();
    } finally {
      this.isBusy.set(false);
    }
  }
}

/** The kind of device, which is where most passkeys are kept. */
export function suggestName(userAgent: string): string {
  const systems: [RegExp, string][] = [
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android device"],
    [/Macintosh/, "Mac"],
    [/Windows/, "Windows PC"],
    [/CrOS/, "Chromebook"],
    [/Linux/, "Linux PC"],
  ];
  return systems.find(([pattern]) => pattern.test(userAgent))?.[1] ?? "Passkey";
}
