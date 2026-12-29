import { Component, inject, input, output, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatDividerModule } from "@angular/material/divider";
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
import { Theme, type ThemeChoice, THEMES } from "../core/theme";
import { ConnectionsButton } from "./connections-button";
import { SeasonPicker } from "./season-picker";
import { ThemeSwatch } from "./theme-swatch";
import { Wordmark } from "./wordmark";

/** The first of a group has a line above it. */
const STARTS_GROUP: ReadonlySet<ThemeChoice> = new Set(["catppuccin-latte", "synthwave"]);

const THEME_ITEMS: readonly { choice: ThemeChoice; label: string; startsGroup: boolean }[] = [
  { choice: "system", label: "Same as the system", startsGroup: false },
  ...THEMES.map(({ name, label }) => ({ choice: name, label, startsGroup: STARTS_GROUP.has(name) })),
];

@Component({
  selector: "app-toolbar",
  imports: [
    ConnectionsButton,
    MatButtonModule,
    MatDividerModule,
    MatIconModule,
    MatMenuModule,
    MatTooltipModule,
    RouterLink,
    SeasonPicker,
    ThemeSwatch,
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
  protected readonly themes = THEME_ITEMS;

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
