import { Component, inject, input, output, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { Router, RouterLink } from "@angular/router";

import { describeError } from "../core/api-error";
import { LINKS } from "../core/links";
import { Notices } from "../core/notices";
import { PageParts } from "../core/page-parts";
import type { Season } from "../core/season";
import { Session } from "../core/session";
import { Theme, type ThemeChoice } from "../core/theme";
import { ConnectionsButton } from "./connections-button";
import { SeasonPicker } from "./season-picker";
import { Wordmark } from "./wordmark";

@Component({
  selector: "app-toolbar",
  imports: [
    ConnectionsButton,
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
  private readonly parts = inject(PageParts);
  private readonly router = inject(Router);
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
    const part = await this.parts.load(() => import("./about"));
    if (part) this.dialog.open(part.About, { width: "560px", autoFocus: "dialog" });
  }

  protected async signOut(): Promise<void> {
    if (this.isSigningOut()) return;
    this.isSigningOut.set(true);
    try {
      await this.session.signOut();
    } catch (error) {
      this.notices.error(`You are still signed in. ${describeError(error).message}`);
      return;
    } finally {
      this.isSigningOut.set(false);
    }
    // Not above: the user is signed out by now, whatever happens here.
    await this.router.navigate(["/login"]);
  }
}
