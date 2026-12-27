import { Component, computed, effect, inject, input, signal, untracked } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { Title } from "@angular/platform-browser";
import { Router } from "@angular/router";

import { LINKS } from "../core/links";
import { currentSeason, isFarAhead, parseSeason, type Season, seasonLabel, seasonPath } from "../core/season";
import { Toolbar } from "../shell/toolbar";
import { Support } from "../support/support";
import { SupportPrompt } from "../support/support-prompt";
import { SeasonStore } from "./season-store";
import { ShowCard } from "./show-card";
import { arrange } from "./show-list";
import { countMatches } from "./show-view";

/** Only longer if AniList or TheTVDB makes it wait. */
const SLOW_MS = 8000;

@Component({
  selector: "app-season-page",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, ShowCard, SupportPrompt, Toolbar],
  providers: [SeasonStore],
  templateUrl: "./season-page.html",
  styleUrl: "./season-page.scss",
})
export class SeasonPage {
  private readonly router = inject(Router);
  protected readonly store = inject(SeasonStore);

  /** From the URL, which is the only place where the season is kept. */
  readonly year = input.required<string>();
  readonly season = input.required<string>();

  protected readonly links = LINKS;
  protected readonly current = computed(
    // The guard has checked it.
    () => parseSeason(this.year(), this.season()) ?? currentSeason()
  );
  protected readonly label = computed(() => seasonLabel(this.current()));
  protected readonly isFarAhead = computed(() => isFarAhead(this.current()));
  /** Stays when another season is chosen. */
  protected readonly showMusic = signal(false);
  protected readonly musicCount = computed(
    () => this.store.shows().filter(({ media }) => media.category === "music").length
  );
  /** AniList allows few requests, so a new season sometimes waits for a minute. */
  protected readonly isSlow = signal(false);
  protected readonly shows = computed(() => arrange(this.store.shows(), { showMusic: this.showMusic() }));
  protected readonly counts = computed(() => countMatches(this.shows()));
  protected readonly libraryError = computed(() => {
    const library = this.store.library();
    return library?.status === "error" ? library.message : "";
  });
  /** What a screen reader announces when it changes. */
  protected readonly announcement = computed(() => {
    switch (this.store.state()) {
      case "loading":
        return `Loading ${this.label()}…${this.isSlow() ? " This can take a minute or two." : ""}`;
      case "ready":
        return `${this.label()}: ${this.shows().length} shows.`;
      default:
        // The page has an alert or a heading for these.
        return "";
    }
  });
  protected readonly placeholders = Array.from({ length: 9 }, (_, index) => index);

  constructor() {
    const title = inject(Title);
    const support = inject(Support);
    effect(() => {
      const season = this.current();
      this.store.season.set(season);
      title.setTitle(`${seasonLabel(season)} · Animetarr`);
    });
    effect(() => {
      const isShown = this.store.state() === "ready" && !this.libraryError();
      untracked(() => support.setSeasonShown(isShown));
    });
    effect((onCleanup) => {
      this.isSlow.set(false);
      // Read, so that every season has its own time.
      this.current();
      if (this.store.state() !== "loading") return;
      const timer = setTimeout(() => this.isSlow.set(true), SLOW_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected show(season: Season): void {
    void this.router.navigate(seasonPath(season), { queryParamsHandling: "preserve" });
  }
}
