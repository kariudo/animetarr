import { httpResource } from "@angular/common/http";
import { computed, effect, inject, Injectable, signal, untracked } from "@angular/core";
import type { CorrectedShow, SeasonResult } from "@api";

import { Api, TIMEOUT_MS } from "../core/api";
import { describeError } from "../core/api-error";
import type { Season } from "../core/season";
import { isDecided, Mismatches } from "./mismatches";
import type { ListedShow } from "./show-view";

function messageOf(part: SeasonResult["library" | "movieLibrary"] | undefined): string {
  return part?.status === "error" ? part.message : "";
}

/** The season that the page shows. Provided by the page, so it ends with it. */
@Injectable()
export class SeasonStore {
  private readonly mismatches = inject(Mismatches);
  readonly season = signal<Season | undefined>(undefined);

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
  readonly shows = computed(() =>
    (this.result()?.shows ?? []).map(
      (show): ListedShow => ({
        ...show,
        isReported: !isDecided(show.match) && this.mismatches.has(show.media),
      })
    )
  );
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
    // Those may have been decided in another browser.
    effect(() => {
      const decided = (this.result()?.shows ?? []).filter(({ match }) => isDecided(match));
      untracked(() => this.mismatches.forget(decided));
    });
  }

  /** Show what became of a show after its match was changed. */
  apply(corrected: CorrectedShow): void {
    this.mismatches.forget([corrected]);
    this.resource.update(
      (season) =>
        season && {
          ...season,
          shows: season.shows.map((show) =>
            show.media.id === corrected.media.id ? { ...show, ...corrected } : show
          ),
        }
    );
  }

  /** Load the season again, e.g. after an error. */
  reload(): void {
    this.resource.reload();
  }
}
