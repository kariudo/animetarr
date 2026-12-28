import { computed, inject, Injectable, signal } from "@angular/core";
import type { CorrectedShow } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError, isOutcomeUnknown } from "../core/api-error";
import { Connections } from "../core/connections";
import { Notices } from "../core/notices";
import { missingSeason, seriesOf, titleOf } from "./show-view";

/**
 * Adds shows to the library. It outlives the page, since adding takes a while
 * and the user may look at another season meanwhile.
 */
@Injectable({ providedIn: "root" })
export class AddShow {
  private readonly api = inject(Api);
  private readonly connections = inject(Connections);
  private readonly notices = inject(Notices);

  /** By TheTVDB id. Two shows can be seasons of the same series. */
  private readonly adding = signal<ReadonlySet<number>>(new Set());
  private readonly added = signal<ReadonlySet<number>>(new Set());

  /** Whether any show is being added. */
  readonly isAdding = computed(() => this.adding().size > 0);

  /** Why nothing can be added now, or empty. */
  readonly problem = this.connections.sonarrProblem;

  /** `other-seasons`: the library has the series, but doesn't get this season of it. */
  stateOf({
    match,
    inLibrary,
    librarySeason,
  }: CorrectedShow): "impossible" | "possible" | "adding" | "in-library" | "other-seasons" {
    const series = seriesOf(match);
    // Movies need Radarr, which is not supported yet.
    if (!series || (match.status !== "matched" && match.status !== "needs-review")) {
      return "impossible";
    }
    // What was added since the season was loaded counts too.
    if (this.added().has(series.tvdbId)) return "in-library";
    if (inLibrary) return missingSeason(series, librarySeason) ? "other-seasons" : "in-library";
    return this.adding().has(series.tvdbId) ? "adding" : "possible";
  }

  /**
   * Add a show whose match is certain, or was confirmed by the user.
   *
   * @param isMatchSaved Its match was saved just now, which stays so if the
   * show can't be added.
   */
  async add(show: CorrectedShow, isMatchSaved = false): Promise<void> {
    const series = seriesOf(show.match);
    if (!series || show.match.status !== "matched") return;
    const { main: title } = titleOf(show.media);
    // Sonarr can have become unavailable while the user was asked.
    if (this.problem()) {
      const saved = isMatchSaved ? "The match was saved, but " : "";
      this.notices.error(`${saved}“${title}” was not added. ${this.problem()}`);
      return;
    }
    const state = this.stateOf(show);
    if (state === "in-library" || state === "other-seasons") this.notices.info(`“${title}” is in Sonarr already.`);
    if (state !== "possible") return;

    this.adding.update((ids) => new Set(ids).add(series.tvdbId));
    try {
      await firstValueFrom(this.api.addSeries({ tvdbId: series.tvdbId }));
      this.remember(series.tvdbId);
      this.notices.info(`Added “${title}” to Sonarr.`);
    } catch (error) {
      const problem = describeError(error);
      const { status, message } = problem;
      // Already in Sonarr, which is what the user wanted.
      if (status === 409) this.remember(series.tvdbId);
      // With 401, the sign-in page has already opened.
      if (isOutcomeUnknown(problem)) {
        // The server's own message says what to do next.
        const advice = problem.isFromServer ? "" : " Check Sonarr before trying again.";
        this.notices.error(`It is not known whether “${title}” was added. ${message}${advice}`);
      } else if (status !== 401) {
        this.notices.error(`“${title}” was not added. ${message}`);
      }
      // Sonarr may be the problem, which then concerns the other shows too.
      if (status === 0 || status >= 500) void this.connections.load(true);
    } finally {
      this.adding.update((ids) => new Set([...ids].filter((id) => id !== series.tvdbId)));
    }
  }

  private remember(tvdbId: number): void {
    this.added.update((ids) => new Set(ids).add(tvdbId));
  }
}
