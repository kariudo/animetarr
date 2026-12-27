import { Component, inject, input, output, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { RouterLink } from "@angular/router";

import { describeError } from "../core/api-error";
import { LINKS } from "../core/links";
import { Notices } from "../core/notices";
import type { Season } from "../core/season";
import { Session } from "../core/session";
import { Theme, type ThemeChoice } from "../core/theme";
import { SeasonPicker } from "./season-picker";
import { Wordmark } from "./wordmark";

@Component({
  selector: "app-toolbar",
  imports: [
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatTooltipModule,
    RouterLink,
    SeasonPicker,
    Wordmark,
  ],
  templateUrl: "./toolbar.html",
  styleUrl: "./toolbar.scss",
})
export class Toolbar {
  private readonly session = inject(Session);
  private readonly dialog = inject(MatDialog);
  private readonly notices = inject(Notices);
  protected readonly theme = inject(Theme);

  readonly season = input.required<Season>();
  readonly seasonChange = output<Season>();

  protected readonly links = LINKS;
  protected readonly isSigningOut = signal(false);
  protected readonly themes: readonly { choice: ThemeChoice; label: string }[] = [
    { choice: "system", label: "Same as the system" },
    { choice: "light", label: "Light" },
    { choice: "dark", label: "Dark" },
  ];

  protected async openAbout(): Promise<void> {
    const { About } = await import("./about");
    this.dialog.open(About, { width: "560px", autoFocus: "dialog" });
  }

  protected async signOut(): Promise<void> {
    if (this.isSigningOut()) return;
    this.isSigningOut.set(true);
    try {
      await this.session.signOut();
    } catch (error) {
      this.notices.error(`You are still signed in. ${describeError(error).message}`);
    } finally {
      this.isSigningOut.set(false);
    }
  }
}
