import { httpResource } from "@angular/common/http";
import { computed, effect, inject, Injectable, signal, untracked } from "@angular/core";
import type { CorrectedShow, SeasonResult } from "@api";

import type { BlockChange } from "../blocks/blocking";
import { Api, TIMEOUT_MS } from "../core/api";
import { describeError } from "../core/api-error";
import type { Season } from "../core/season";
import { AddShow } from "./add-show";
import { distinguish } from "./heading";
import { isDecided, Mismatches } from "./mismatches";
import type { ListedShow } from "./show-view";

function messageOf(part: SeasonResult["library" | "movieLibrary"] | undefined): string {
  return part?.status === "error" ? part.message : "";
}

/** The season that the page shows. Provided by the page, so it ends with it. */
@Injectable()
export class SeasonStore {
  private readonly addShow = inject(AddShow);
  private readonly mismatches = inject(Mismatches);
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
      // It can be added again, so "Hide what is already added" doesn't apply to it.
      const library = this.addShow.isGone(show) ? { inLibrary: false, librarySeason: null } : {};
      return [{ ...show, ...library, blockedBy, isReported: !isDecided(show.match) && this.mismatches.has(show.media) }];
    })
  );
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

  constructor() {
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
