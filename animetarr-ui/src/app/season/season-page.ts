import {
  afterNextRender,
  Component,
  computed,
  DOCUMENT,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Title } from "@angular/platform-browser";
import { Router } from "@angular/router";
import type { CorrectedShow } from "@api";

import { Blocking } from "../blocks/blocking";
import { Connections } from "../core/connections";
import { LINKS } from "../core/links";
import { currentSeason, isFarAhead, parseSeason, type Season, seasonLabel, seasonPath } from "../core/season";
import { Toolbar } from "../shell/toolbar";
import { Support } from "../support/support";
import { SupportPrompt } from "../support/support-prompt";
import { AcceptMatch, type ChangedMatch } from "./accept-match";
import { AddShow } from "./add-show";
import { Browse } from "./browse";
import { BrowseBar } from "./browse-bar";
import { DataWarning } from "./data-warning";
import { Dismissals } from "./dismissals";
import { nameOf } from "./heading";
import { NoMatches } from "./no-matches";
import { SeasonStore } from "./season-store";
import { ShowCard } from "./show-card";
import type { ListedShow } from "./show-view";
import { SuggestionQueue } from "./suggestion-queue";
import { SuggestionReview } from "./suggestion-review";
import { SuggestionStatus } from "./suggestion-status";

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

function isForRadarr({ media, match }: ListedShow): boolean {
  return match.target ? match.target.kind === "movie" : media.category === "movie";
}

function isForSonarr({ media, match }: ListedShow): boolean {
  return match.target ? match.target.kind === "series" : media.category !== "movie" && media.category !== "music";
}

/** How long a click can still be meant for what was in its place before. */
const SETTLING_MS = 500;

/** More than fit on a large screen. */
const CARDS_AT_ONCE = 24;

@Component({
  selector: "app-season-page",
  imports: [
    BrowseBar,
    DataWarning,
    MatButtonModule,
    MatIconModule,
    MatProgressBarModule,
    NoMatches,
    ShowCard,
    SuggestionReview,
    SuggestionStatus,
    SupportPrompt,
    Toolbar,
  ],
  providers: [Browse, SeasonStore, SuggestionQueue],
  templateUrl: "./season-page.html",
  styleUrls: ["./season-page.scss", "./banner.scss"],
})
export class SeasonPage {
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  protected readonly acceptMatch = inject(AcceptMatch);
  private readonly blocking = inject(Blocking);
  private readonly addShow = inject(AddShow);
  private readonly dismissals = inject(Dismissals);
  protected readonly connections = inject(Connections);
  protected readonly store = inject(SeasonStore);
  protected readonly browse = inject(Browse);
  private readonly queue = inject(SuggestionQueue);

  /** From the URL, which is the only place where the season is kept. */
  readonly year = input.required<string>();
  readonly season = input.required<string>();

  private readonly cardList = viewChildren(ShowCard);
  private readonly review = viewChild(SuggestionReview);
  private readonly bar = viewChild(BrowseBar);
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
  /** Whether the page has one suggestion after the other instead of the list. */
  protected readonly isInQueue = computed(() => this.browse.options().queue !== undefined);
  protected readonly isSortedByRating = computed(() => !this.isInQueue() && this.browse.options().sort === "suggested");
  protected readonly shows = computed(() => {
    if (!this.isInQueue()) return this.browse.list().shows;
    const current = this.queue.current();
    return current ? [current] : [];
  });
  /** Whether the first suggestions have just put the list in another order. */
  protected readonly isSettling = signal(false);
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
  /** Whether something in the list is on TMDB, or would be. */
  protected readonly hasMovies = computed(() => this.shows().some(isForRadarr));
  /** What doesn't work now, for the services that the list needs. */
  protected readonly problems = computed(() => {
    const { sonarrProblem, radarrProblem } = this.connections;
    const series = describeProblem("Sonarr", "shows", sonarrProblem(), this.store.libraryError());
    const movies = describeProblem("Radarr", "movies", radarrProblem(), this.store.movieLibraryError());
    const shows = this.shows();
    return [
      shows.length === 0 || shows.some(isForSonarr) ? series : "",
      this.hasMovies() ? movies : "",
    ].filter((text) => text !== "");
  });
  /** Whether one of them could not say what it has when the season was loaded. */
  private readonly isLibraryUnknown = computed(
    () => this.store.libraryError() !== "" || this.store.movieLibraryError() !== ""
  );
  private readonly hasProblem = computed(
    () => this.connections.sonarrProblem() !== "" || this.connections.radarrProblem() !== ""
  );
  /** What a screen reader announces when it changes. */
  protected readonly announcement = computed(() => {
    switch (this.state()) {
      case "loading":
        return `Loading ${this.label()}…${this.isSlow() ? " This can take a minute or two." : ""}`;
      case "ready":
        return this.isInQueue() ? "" : `${this.label()}: ${this.browse.count()}.`;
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
    this.acceptMatch.changed.pipe(takeUntilDestroyed()).subscribe((change) => this.moveOn(change));
    this.blocking.changed.pipe(takeUntilDestroyed()).subscribe((change) => {
      const before = this.shows().map(({ media }) => media.id);
      const { activeElement } = this.document;
      const at = this.cardList().findIndex((card) => card.hasFocus(activeElement));
      this.store.changeBlocks(change);
      // Its card may have left, and the next one is what the user would look at then.
      const nearest = at < 0 ? [] : [...before.slice(at), ...before.slice(0, at).reverse()];
      if (this.isInQueue()) this.review()?.regainFocus();
      else this.whenFocusIsLost(() => this.focusFirst(nearest));
    });
    effect(() => this.store.isSortedByRating.set(this.isSortedByRating()));
    effect(() => this.store.withEarlier.set(this.browse.options().earlier));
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
    effect((onCleanup) => {
      if (!this.store.hasRatings() || !untracked(this.isSortedByRating)) return;
      this.isSettling.set(true);
      const timer = setTimeout(() => this.isSettling.set(false), SETTLING_MS);
      onCleanup(() => clearTimeout(timer));
    });
    let wasInQueue = false;
    effect(() => {
      const isInQueue = this.isInQueue();
      if (wasInQueue && !isInQueue) {
        this.whenFocusIsLost(() => {
          if (!this.bar()?.focusSuggestions()) this.heading().nativeElement.focus({ preventScroll: true });
        });
      }
      wasInQueue = isInQueue;
    });
    let hadProblem = false;
    effect(() => {
      const hasProblem = this.hasProblem();
      // They work again, so they can say what they have.
      if (hadProblem && !hasProblem && untracked(this.isLibraryUnknown)) this.store.reload();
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
    const hadProblem = this.hasProblem();
    await this.connections.load(true);
    // Otherwise, it is loaded again once the problem is over.
    if (this.isLibraryUnknown() && !hadProblem) this.store.reload();
  }

  protected correct(show: CorrectedShow): void {
    const { id } = show.media;
    const find = () => this.shows().find(({ media }) => media.id === id);
    const before = find();
    if (before && show.match.status === "matched") this.browse.keep(before);
    this.store.apply(show);
    if (!before) return;
    if (this.isInQueue()) this.review()?.regainFocus();
    // Its card has left the list, and the focus with it.
    else if (!find()) this.focusHeading();
    // The button that was pressed may have been replaced.
    else this.whenFocusIsLost(() => this.cardOf(id)?.focusMatch());
  }

  /** Its card stays where it is, although such shows are at the end. */
  protected dismiss(show: ListedShow, isDismissed: boolean): void {
    this.browse.keep(show);
    if (isDismissed) void this.dismissals.dismiss(show);
    else this.dismissals.set(show, false);
  }

  /** Ask what to block of the franchise of a show. */
  protected block(show: ListedShow): void {
    const library = this.store.shows().flatMap((one) => {
      if (!this.addShow.libraryOf(one).inLibrary) return [];
      return [[one.media.id, one.match.target?.kind === "movie" ? "Radarr" : "Sonarr"] as const];
    });
    const { id } = show.media;
    void this.blocking.open({ anilistId: id, name: nameOf(show), season: this.current(), library: new Map(library) });
  }

  /** The first of these that is still there, or else the heading. */
  private focusFirst(ids: readonly number[]): void {
    const card = ids.map((id) => this.cardOf(id)).find((one) => one !== undefined);
    if (card) card.focus();
    else this.heading().nativeElement.focus({ preventScroll: true });
  }

  /** After a match was accepted, or that was undone. */
  private moveOn({ show, isUndone, isFromKeyboard }: ChangedMatch): void {
    // The next one gets the focus, unless a pointer is still at this one.
    if (!isUndone && isFromKeyboard && this.browse.options().view === "review") {
      this.whenFocusIsLost(() => {
        const cards = this.cardList();
        const index = cards.findIndex((card) => card.show().media.id === show.media.id);
        const next = index < 0 ? undefined : cards.slice(index + 1).find((card) => card.hasGuess());
        next?.focusMatch(true);
      });
    }
    this.correct(show);
  }

  private cardOf(id: number): ShowCard | undefined {
    return this.cardList().find((card) => card.show().media.id === id);
  }

  private whenFocusIsLost(regain: () => void): void {
    afterNextRender(
      () => {
        const { activeElement, body } = this.document;
        if (!activeElement || activeElement === body) regain();
      },
      { injector: this.injector }
    );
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
