import { httpResource } from "@angular/common/http";
import { computed, DOCUMENT, effect, inject, Injectable, linkedSignal, signal, untracked } from "@angular/core";
import type { CorrectedShow, SeasonResult, Suggestion } from "@api";
import { filter, fromEvent, type Observable, of, switchMap, take, timer } from "rxjs";

import type { BlockChange } from "../blocks/blocking";
import { Api, TIMEOUT_MS } from "../core/api";
import { describeError } from "../core/api-error";
import { Preferences } from "../core/preferences";
import type { Season } from "../core/season";
import { AddShow } from "./add-show";
import { Dismissals } from "./dismissals";
import { distinguish } from "./heading";
import { isDecided, Mismatches } from "./mismatches";
import type { ListedShow } from "./show-view";

function messageOf(part: SeasonResult["library" | "movieLibrary"] | undefined): string {
  return part?.status === "error" ? part.message : "";
}

/** While suggestions are prepared, how often to ask how far that is. */
const REFRESH_MS = 30_000;
/** If the server has none, although they are on: it may not have known that yet. */
const FIRST_REFRESH_MS = 2_000;
/** The most to wait if nothing changes. AniList is not asked again sooner after a problem either. */
const MAX_REFRESH_MS = 300_000;

/** How the shows of a season are rated. */
interface Ratings {
  /** Every show of the season, rated or not. */
  listed: ReadonlySet<number>;
  suggestions: ReadonlyMap<number, Suggestion>;
}

/** The season that the page shows. Provided by the page, so it ends with it. */
@Injectable()
export class SeasonStore {
  private readonly api = inject(Api);
  private readonly addShow = inject(AddShow);
  private readonly mismatches = inject(Mismatches);
  private readonly dismissals = inject(Dismissals);
  private readonly preferences = inject(Preferences);
  private readonly document = inject(DOCUMENT);
  readonly season = signal<Season | undefined>(undefined);
  /** Whether to list what still airs from earlier seasons, which AniList has to be asked for. */
  readonly withEarlier = signal(false);

  /**
   * Choosing another season cancels the request for the last one, so that a
   * late answer never appears under the wrong season.
   */
  private readonly resource = httpResource<SeasonResult>(() => {
    const season = this.season();
    return season && { url: Api.seasonUrl(season), timeout: TIMEOUT_MS };
  });

  private readonly result = computed(() =>
    this.resource.hasValue() ? this.resource.value() : undefined
  );
  /** Apart from what it depends on, since a changed match is no reason to load anything. */
  private readonly hasResult = computed(() => this.result() !== undefined);

  /**
   * The same season with the shows from earlier ones, once the season itself is
   * there. So that doesn't have to wait for them, and stays if they fail.
   */
  private readonly earlierResource = httpResource<SeasonResult>(() => {
    const season = this.season();
    if (!season || !this.withEarlier() || !this.hasResult()) return undefined;
    return { url: Api.earlierUrl(season), timeout: TIMEOUT_MS };
  });
  private readonly earlierResult = computed(() =>
    this.earlierResource.hasValue() ? this.earlierResource.value() : undefined
  );
  readonly isLoadingEarlier = computed(() => this.earlierResource.isLoading());
  /** Why the shows from earlier seasons are missing, or empty. */
  readonly earlierError = computed(() => {
    const error = this.earlierResource.isLoading() ? undefined : this.earlierResource.error();
    if (error) return describeError(error).message;
    const continuing = this.earlierResult()?.continuing;
    return continuing?.status === "error" ? continuing.message : "";
  });

  readonly shows = computed(() => distinguish(this.listed()));
  private readonly listed = computed(() =>
    [
      ...(this.result()?.shows ?? []),
      ...(this.earlierResult()?.shows.filter(({ isContinuing }) => isContinuing) ?? []),
    ].flatMap((show): ListedShow[] => {
      const server = show.blockedBy ?? null;
      const blockedBy = this.blockChanges().reduce((before, { change }) => change(show, before), server);
      // Its match is only looked up now, so there is nothing to say about it yet.
      if (server && !blockedBy) return [];
      // It can be added again, so leaving out what was added doesn't apply to it.
      const library = this.addShow.isGone(show) ? { inLibrary: false, librarySeason: null } : {};
      const isReported = !isDecided(show.match) && this.mismatches.has(show.media);
      return [{ ...show, ...library, blockedBy, isReported, suggestion: this.suggestionOf(show.media.id) }];
    })
  );

  private readonly isSuggesting = computed(() => this.preferences.saved().suggestions);
  /** What the suggestions are based on, or why there are none. Undefined while they are off, or it isn't known. */
  readonly suggestions = computed(() =>
    this.isSuggesting() ? (this.earlierResult() ?? this.result())?.suggestions : undefined
  );
  /**
   * Whether the page lists the shows by how they are rated. New ratings then have
   * to wait, or a card would move to where the pointer is.
   */
  readonly isSortedByRating = signal(false);
  private readonly newestRatings = computed((): Ratings => {
    const shows = [...(this.result()?.shows ?? []), ...(this.earlierResult()?.shows ?? [])];
    return {
      listed: new Set(shows.map(({ media }) => media.id)),
      suggestions: new Map(shows.flatMap(({ media, suggestion }) => (suggestion ? [[media.id, suggestion]] : []))),
    };
  });
  private readonly ratings = linkedSignal<{ season?: Season; newest: Ratings; isHeld: boolean }, Ratings>({
    source: () => ({ season: this.season(), newest: this.newestRatings(), isHeld: this.isSortedByRating() }),
    computation: ({ season, newest, isHeld }, previous) => {
      if (!previous || !isHeld || previous.source.season !== season) return newest;
      // The first ones are what the user is waiting for.
      if (previous.value.suggestions.size === 0) return newest;
      // What wasn't listed before moves the others anyway.
      const { listed, suggestions } = previous.value;
      const added = [...newest.suggestions].filter(([id]) => !listed.has(id));
      return { listed: new Set([...listed, ...newest.listed]), suggestions: new Map([...suggestions, ...added]) };
    },
  });
  readonly hasRatings = computed(() => this.ratings().suggestions.size > 0);
  /** Whether there are newer ratings than those that the list is sorted by. */
  readonly hasNewRatings = computed(() => {
    const { suggestions } = this.ratings();
    const newest = [...this.newestRatings().suggestions];
    return this.isSuggesting() && newest.some(([id, { score }]) => suggestions.get(id)?.score !== score);
  });
  /** What the user has blocked, or no longer, since the season was loaded. */
  private readonly blockChanges = signal<readonly { at: number; change: BlockChange }[]>([]);
  /** Why it is not known what is in Sonarr, or empty. */
  readonly libraryError = computed(() => messageOf(this.result()?.library));
  /** The same for Radarr. */
  readonly movieLibraryError = computed(() => messageOf(this.result()?.movieLibrary));
  /** Why the music videos are missing, or empty. */
  readonly musicError = computed(() => messageOf(this.result()?.music));

  /** Why the season can't be shown, or empty. */
  readonly error = computed(() => {
    const error = this.resource.isLoading() ? undefined : this.resource.error();
    return error ? describeError(error).message : "";
  });

  readonly state = computed<"loading" | "error" | "empty" | "ready">(() => {
    if (this.error()) return "error";
    if (!this.result()) return "loading";
    return this.shows().length > 0 ? "ready" : "empty";
  });

  /** Counts the times that it was asked how far the suggestions are. */
  private readonly refreshes = signal(0);
  private readonly isWaiting = computed(() => {
    if (!this.isSuggesting() || !this.hasResult()) return false;
    const status = this.suggestions()?.status;
    return status === undefined || status === "preparing";
  });

  constructor() {
    this.refreshWhileWaiting();
    let start = 0;
    effect(() => {
      // Changing a match is neither of them.
      const status = this.resource.status();
      if (status === "loading" || status === "reloading") start = this.addShow.now();
      else if (status === "resolved") untracked(() => this.addShow.forgetUntil(start));
    });
    effect(() => {
      if (this.resource.status() !== "resolved" || this.earlierResource.isLoading()) return;
      const later = untracked(this.blockChanges).filter(({ at }) => at > start);
      untracked(() => this.blockChanges.set(later));
      // They came while it was loading, which can be too late for the server.
      if (later.length > 0) untracked(() => this.reload());
    });
    // Those may have been decided in another browser.
    effect(() => {
      const decided = (this.result()?.shows ?? []).filter(({ match }) => isDecided(match));
      untracked(() => this.mismatches.forget(decided));
    });
  }

  private suggestionOf(id: number): Suggestion | undefined {
    const suggestion = this.isSuggesting() ? this.ratings().suggestions.get(id) : undefined;
    return suggestion && this.dismissals.update(id, suggestion);
  }

  /** Sort by the newest ratings from now on. */
  useNewRatings(): void {
    this.ratings.set(this.newestRatings());
  }

  /** Nothing but the suggestions changes, so this doesn't disturb whoever looks at the shows. */
  private refreshWhileWaiting(): void {
    let season: Season | undefined;
    let known: number | undefined;
    let unchanged = 0;
    effect((onCleanup) => {
      const current = this.season();
      const withEarlier = this.withEarlier();
      this.refreshes();
      if (!current || !this.isWaiting()) return;
      const state = untracked(this.suggestions);
      const progress = state?.status === "preparing" ? state.known : undefined;
      unchanged = season === current && known === progress ? unchanged + 1 : 0;
      [season, known] = [current, progress];
      const usual = (state ? REFRESH_MS : FIRST_REFRESH_MS) * 2 ** unchanged;
      const hasProblem = state?.status === "preparing" && state.problem !== undefined;
      const url = withEarlier ? Api.earlierUrl(current) : Api.seasonUrl(current);
      const again = () => this.refreshes.update((count) => count + 1);
      const refreshing = timer(hasProblem ? MAX_REFRESH_MS : Math.min(usual, MAX_REFRESH_MS))
        .pipe(
          switchMap(() => this.untilVisible()),
          switchMap(() => this.api.season(url))
        )
        // A failure needs no message, since the season itself is there.
        .subscribe({ next: (result) => this.takeSuggestions(result), error: again, complete: again });
      onCleanup(() => refreshing.unsubscribe());
    });
  }

  private untilVisible(): Observable<unknown> {
    if (!this.document.hidden) return of(undefined);
    return fromEvent(this.document, "visibilitychange").pipe(filter(() => !this.document.hidden), take(1));
  }

  private takeSuggestions({ shows, suggestions }: SeasonResult): void {
    // What is loading has them too, and changing something now would stop that.
    if (this.resource.isLoading() || this.earlierResource.isLoading()) return;
    const newest = new Map(shows.map(({ media, suggestion }) => [media.id, suggestion]));
    const update = (season: SeasonResult | undefined) =>
      season && {
        ...season,
        suggestions,
        shows: season.shows.map((show) =>
          newest.has(show.media.id) ? { ...show, suggestion: newest.get(show.media.id) } : show
        ),
      };
    this.resource.update(update);
    if (this.earlierResult()) this.earlierResource.update(update);
  }

  /** Show what became of a show after its match was changed. */
  apply(corrected: CorrectedShow): void {
    this.mismatches.forget([corrected]);
    const correct = (season: SeasonResult | undefined) =>
      season && {
        ...season,
        shows: season.shows.map((show) =>
          show.media.id === corrected.media.id ? { ...show, ...corrected } : show
        ),
      };
    this.resource.update(correct);
    if (this.earlierResult()) this.earlierResource.update(correct);
  }

  /** Something was blocked, or no longer. It shows at once, and the server says the rest. */
  changeBlocks(change: BlockChange): void {
    this.blockChanges.update((changes) => [...changes, { at: this.addShow.now(), change }]);
    this.reload();
  }

  /** Load the season again, e.g. after an error. */
  reload(): void {
    this.resource.reload();
    this.reloadEarlier();
  }

  reloadEarlier(): void {
    this.earlierResource.reload();
  }
}
