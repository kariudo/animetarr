import {
  afterNextRender,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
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
import { SeasonStore } from "./season-store";
import { ShowCard } from "./show-card";
import { arrange, parseView, type View, VIEWS } from "./show-list";

/** Only longer if AniList or TheTVDB makes it wait. */
const SLOW_MS = 8000;

/** What can't be done with a service at the moment, and why. Empty if all is well. */
function describeProblem(service: string, what: string, problem: string, libraryError: string): string {
  return [
    problem && `Nothing can be added to ${service} at the moment.`,
    libraryError && `It is not known which of these ${what} are already in ${service}.`,
    problem || libraryError,
  ]
    .filter((text) => text !== "")
    .join(" ");
}

@Component({
  selector: "app-season-page",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, ShowCard, SupportPrompt, Toolbar],
  providers: [SeasonStore],
  templateUrl: "./season-page.html",
  styleUrl: "./season-page.scss",
})
export class SeasonPage {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  protected readonly connections = inject(Connections);
  protected readonly store = inject(SeasonStore);

  /** From the URL, which is the only place where the season is kept. */
  readonly year = input.required<string>();
  readonly season = input.required<string>();

  /** Which part of the season to show, also from the URL. */
  readonly view = input<string>();

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");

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
  protected readonly currentView = computed(() => parseView(this.view()));
  protected readonly shows = computed(() => this.listOf(this.currentView()));
  /** Those with shows, and the current one, which has to have a button to leave it. */
  protected readonly views = computed(() =>
    VIEWS.map((item) => ({ ...item, count: this.listOf(item.key).length })).filter(
      ({ key, count }) => count > 0 || key === this.currentView()
    )
  );
  protected readonly hasMovies = computed(() =>
    this.store.shows().some(({ media, match }) => media.category === "movie" || match.target?.kind === "movie")
  );
  /** What doesn't work now, for the services that this season needs. */
  protected readonly problems = computed(() => {
    const { sonarrProblem, radarrProblem } = this.connections;
    const series = describeProblem("Sonarr", "shows", sonarrProblem(), this.store.libraryError());
    const movies = describeProblem("Radarr", "movies", radarrProblem(), this.store.movieLibraryError());
    return [series, this.hasMovies() ? movies : ""].filter((text) => text !== "");
  });
  private readonly libraryError = computed(
    () => this.store.libraryError() || this.store.movieLibraryError()
  );
  private readonly hasProblem = computed(
    () => this.connections.sonarrProblem() !== "" || this.connections.radarrProblem() !== ""
  );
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
      const isShown = this.store.state() === "ready" && !this.store.libraryError();
      untracked(() => support.setSeasonShown(isShown));
    });
    effect(() => {
      // Once the season is there, since the last requests to AniList and
      // TheTVDB tell whether those work.
      this.store.state();
      untracked(() => void this.connections.load());
    });
    let hadProblem = false;
    effect(() => {
      const hasProblem = this.hasProblem();
      // They work again, so they can say what they have.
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

  private listOf(view: View | undefined) {
    return arrange(this.store.shows(), { showMusic: this.showMusic(), view });
  }

  protected toggleView(view: View): void {
    this.setView(view === this.currentView() ? undefined : view);
  }

  protected setView(view: View | undefined): void {
    void this.router.navigate([], { queryParams: { view }, queryParamsHandling: "merge" });
  }

  protected async checkAgain(): Promise<void> {
    const hadProblem = this.hasProblem();
    await this.connections.load(true);
    // Otherwise, it is loaded again once the problem is over.
    if (this.libraryError() && !hadProblem) this.store.reload();
  }

  protected correct(show: CorrectedShow): void {
    this.store.apply(show);
    if (this.shows().some(({ media }) => media.id === show.media.id)) return;
    // Its card has left the list, and the focus with it.
    afterNextRender(() => this.heading().nativeElement.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }

  protected show(season: Season): void {
    void this.router.navigate(seasonPath(season), { queryParamsHandling: "preserve" });
  }
}
