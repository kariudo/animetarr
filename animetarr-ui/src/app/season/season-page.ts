import {
  afterNextRender,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { Title } from "@angular/platform-browser";
import { Router } from "@angular/router";
import type { CorrectedShow } from "@api";

import { Connections } from "../core/connections";
import { LINKS } from "../core/links";
import { currentSeason, isFarAhead, parseSeason, type Season, seasonLabel, seasonPath } from "../core/season";
import { Toolbar } from "../shell/toolbar";
import { Support } from "../support/support";
import { SupportPrompt } from "../support/support-prompt";
import { AddShow } from "./add-show";
import { Browse } from "./browse";
import { BrowseBar } from "./browse-bar";
import { NoMatches } from "./no-matches";
import { SeasonStore } from "./season-store";
import { ShowCard } from "./show-card";

/** Only longer if AniList or TheTVDB makes it wait. */
const SLOW_MS = 8000;

/** More than fit on a large screen. */
const CARDS_AT_ONCE = 24;

@Component({
  selector: "app-season-page",
  imports: [
    BrowseBar,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    NoMatches,
    ShowCard,
    SupportPrompt,
    Toolbar,
  ],
  providers: [Browse, SeasonStore],
  templateUrl: "./season-page.html",
  styleUrl: "./season-page.scss",
})
export class SeasonPage {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  protected readonly connections = inject(Connections);
  protected readonly addShow = inject(AddShow);
  protected readonly store = inject(SeasonStore);
  protected readonly browse = inject(Browse);

  /** From the URL, which is the only place where the season is kept. */
  readonly year = input.required<string>();
  readonly season = input.required<string>();

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");

  protected readonly links = LINKS;
  protected readonly current = computed(
    // The guard has checked it.
    () => parseSeason(this.year(), this.season()) ?? currentSeason()
  );
  protected readonly label = computed(() => seasonLabel(this.current()));
  protected readonly isFarAhead = computed(() => isFarAhead(this.current()));
  /** AniList allows few requests, so a new season sometimes waits for a minute. */
  protected readonly isSlow = signal(false);
  protected readonly shows = computed(() => this.browse.list().shows);
  /**
   * A phone needs most of a second for a few hundred cards. So after a choice
   * the first ones appear at once, and the others right after them.
   */
  private readonly limit = linkedSignal({ source: this.browse.options, computation: () => CARDS_AT_ONCE });
  protected readonly cards = computed(() => this.shows().slice(0, this.limit()));
  /** The shows can wait a moment for what the user wants to see of them. */
  protected readonly state = computed(() => {
    const state = this.store.state();
    return state === "ready" && !this.browse.isReady() ? "loading" : state;
  });
  protected readonly libraryError = computed(() => {
    const library = this.store.library();
    return library?.status === "error" ? library.message : "";
  });
  /** What a screen reader announces when it changes. */
  protected readonly announcement = computed(() => {
    switch (this.state()) {
      case "loading":
        return `Loading ${this.label()}…${this.isSlow() ? " This can take a minute or two." : ""}`;
      case "ready":
        return `${this.label()}: ${this.browse.count()}.`;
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
    effect(() => this.store.withEarlier.set(this.browse.options().earlier));
    effect(() => {
      const isShown = this.store.state() === "ready" && !this.libraryError();
      untracked(() => support.setSeasonShown(isShown));
    });
    effect(() => {
      // Once the season is there, since the last requests to AniList and
      // TheTVDB tell whether those work.
      this.store.state();
      untracked(() => void this.connections.load());
    });
    effect((onCleanup) => {
      if (this.limit() >= this.shows().length) return;
      let timer: ReturnType<typeof setTimeout>;
      const frame = requestAnimationFrame(() => {
        timer = setTimeout(() => this.limit.update((limit) => limit + CARDS_AT_ONCE));
      });
      onCleanup(() => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      });
    });
    let hadProblem = false;
    effect(() => {
      const hasProblem = this.addShow.problem() !== "";
      // Sonarr works again, so it can say what it has.
      if (hadProblem && !hasProblem && untracked(this.libraryError)) this.store.reload();
      hadProblem = hasProblem;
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

  protected async checkAgain(): Promise<void> {
    const hadProblem = this.addShow.problem() !== "";
    await this.connections.load(true);
    // Otherwise, it is loaded again once the problem is over.
    if (this.libraryError() && !hadProblem) this.store.reload();
  }

  protected correct(show: CorrectedShow): void {
    this.store.apply(show);
    if (this.shows().some(({ media }) => media.id === show.media.id)) return;
    // Its card has left the list, and the focus with it.
    this.focusHeading();
  }

  protected focusHeading(): void {
    afterNextRender(() => this.heading().nativeElement.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }

  protected show(season: Season): void {
    void this.router.navigate(seasonPath(season), { queryParamsHandling: "preserve" });
  }
}
