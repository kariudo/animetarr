import { httpResource } from "@angular/common/http";
import { computed, Injectable, signal } from "@angular/core";
import type { SeasonResult } from "@api";

import { Api, TIMEOUT_MS } from "../core/api";
import { describeError } from "../core/api-error";
import type { Season } from "../core/season";

/** The season that the page shows. Provided by the page, so it ends with it. */
@Injectable()
export class SeasonStore {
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
  readonly shows = computed(() => this.result()?.shows ?? []);
  readonly library = computed(() => this.result()?.library);
  /** Why the music videos are missing, or empty. */
  readonly musicError = computed(() => {
    const music = this.result()?.music;
    return music?.status === "error" ? music.message : "";
  });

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

  /** Load the season again, e.g. after an error. */
  reload(): void {
    this.resource.reload();
  }
}
