import { computed, inject, Injectable, signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import type { ShowResult } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError, isOutcomeUnknown } from "../core/api-error";
import { Notices } from "../core/notices";
import { PageParts } from "../core/page-parts";
import { seriesOf, titleOf } from "./show-view";

/**
 * Adds shows to the library. It outlives the page, since adding takes a while
 * and the user may look at another season meanwhile.
 */
@Injectable({ providedIn: "root" })
export class AddShow {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly notices = inject(Notices);
  private readonly parts = inject(PageParts);

  /** By TheTVDB id. Two shows can be seasons of the same series. */
  private readonly adding = signal<ReadonlySet<number>>(new Set());
  private readonly added = signal<ReadonlySet<number>>(new Set());

  /** Whether any show is being added. */
  readonly isAdding = computed(() => this.adding().size > 0);

  stateOf({ match, inLibrary }: ShowResult): "impossible" | "possible" | "adding" | "in-library" {
    const series = seriesOf(match);
    // Movies need Radarr, which is not supported yet.
    if (!series || (match.status !== "matched" && match.status !== "needs-review")) {
      return "impossible";
    }
    // What was added since the season was loaded counts too.
    if (inLibrary || this.added().has(series.tvdbId)) return "in-library";
    return this.adding().has(series.tvdbId) ? "adding" : "possible";
  }

  /** Add a show, after asking about it if the match is doubtful. */
  async add(show: ShowResult): Promise<void> {
    const series = seriesOf(show.match);
    if (!series || this.stateOf(show) !== "possible") return;
    if (show.match.status !== "matched" && !(await this.confirm(show))) return;
    // It may have been added from another card meanwhile.
    if (this.stateOf(show) !== "possible") return;

    const { main: title } = titleOf(show.media);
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
    } finally {
      this.adding.update((ids) => new Set([...ids].filter((id) => id !== series.tvdbId)));
    }
  }

  private remember(tvdbId: number): void {
    this.added.update((ids) => new Set(ids).add(tvdbId));
  }

  /** To let the user correct the match, open another dialog here instead. */
  private async confirm(show: ShowResult): Promise<boolean> {
    const part = await this.parts.load(() => import("./confirm-match"));
    if (!part) return false;
    const dialog = this.dialog.open<unknown, ShowResult, boolean>(part.ConfirmMatch, {
      data: show,
      width: "520px",
      autoFocus: "dialog",
    });
    return (await firstValueFrom(dialog.afterClosed())) === true;
  }
}
