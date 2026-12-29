import { httpResource } from "@angular/common/http";
import { Component, computed, type ElementRef, inject, viewChild } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { RouterLink } from "@angular/router";
import type { Passkey, PasskeySettings } from "@api";
import { firstValueFrom } from "rxjs";

import { describeError } from "../core/api-error";
import { LINKS } from "../core/links";
import { Notices } from "../core/notices";
import { Passkeys } from "../core/passkeys";
import { Wordmark } from "../shell/wordmark";
import { AddPasskey } from "./add-passkey";
import { BlockedFranchises } from "./blocked-franchises";
import { RemovePasskey } from "./remove-passkey";
import { RenamePasskey } from "./rename-passkey";
import { ShownTabs } from "./shown-tabs";
import { SuggestionSetting } from "./suggestion-setting";

/** Why no passkey can be added here, or "ready". */
type Situation = "not-set" | "not-https" | "ip-address" | "elsewhere" | "own-tab" | "unsupported" | "ready";

@Component({
  selector: "app-settings-page",
  imports: [BlockedFranchises, MatButtonModule, MatIconModule, MatProgressBarModule, MatTooltipModule, RouterLink, ShownTabs, SuggestionSetting, Wordmark],
  templateUrl: "./settings-page.html",
  styleUrls: ["./section.scss", "./settings-page.scss"],
  host: { "(document:visibilitychange)": "refresh()" },
})
export class SettingsPage {
  private readonly passkeys = inject(Passkeys);
  private readonly dialog = inject(MatDialog);
  private readonly notices = inject(Notices);

  private readonly resource = httpResource<PasskeySettings>(() => "/passkeys");
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");

  protected readonly links = LINKS;
  protected readonly here = location.origin;
  protected readonly settings = computed(() =>
    this.resource.hasValue() ? this.resource.value() : undefined
  );
  protected readonly error = computed(() => {
    const error = this.resource.isLoading() ? undefined : this.resource.error();
    return error ? describeError(error).message : "";
  });

  protected readonly situation = computed((): Situation => {
    const settings = this.settings();
    if (!settings) return "ready";
    if (settings.problem) return settings.problem;
    if (settings.origin !== location.origin) return "elsewhere";
    return this.passkeys.support("create");
  });

  protected reload(): void {
    this.resource.reload();
  }

  /** One may have been added in another tab. */
  protected refresh(): void {
    if (document.visibilityState === "visible") this.reload();
  }

  protected async add(): Promise<void> {
    const dialog = this.dialog.open<AddPasskey, never, Passkey>(AddPasskey, { width: "460px" });
    const added = await firstValueFrom(dialog.afterClosed());
    if (added) this.notices.info(`“${added.name}” was added. You can sign in with it from now on.`);
    this.reload();
  }

  protected async rename(passkey: Passkey): Promise<void> {
    const dialog = this.dialog.open(RenamePasskey, { width: "460px", data: passkey });
    await firstValueFrom(dialog.afterClosed());
    this.reload();
  }

  protected async remove(passkey: Passkey): Promise<void> {
    const dialog = this.dialog.open<RemovePasskey, Passkey, boolean>(RemovePasskey, {
      width: "460px",
      data: passkey,
      autoFocus: "dialog",
    });
    const isRemoved = (await firstValueFrom(dialog.afterClosed())) === true;
    // The sign-in page has opened if this session was started with it.
    if (isRemoved && passkey.isCurrent) return;
    this.reload();
    if (!isRemoved) return;
    this.notices.info(`“${passkey.name}” was removed.`);
    // The button that opened the dialog goes away.
    this.heading().nativeElement.focus();
  }

  protected formatDate(date: string): string {
    return new Date(date).toLocaleDateString(undefined, { dateStyle: "medium" });
  }

  protected formatTime(date: string): string {
    return new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
}
