import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError, isOutcomeUnknown } from "../core/api-error";
import { Connections } from "../core/connections";
import { Notices } from "../core/notices";
import { PageParts } from "../core/page-parts";
import { AddShow } from "./add-show";
import { nameOf } from "./heading";
import { type ListedShow, needsReview, seriesOf } from "./show-view";

export interface RemoveDialogData {
  tvdbId: number;
  /** What the show is called on its card. */
  name: string;
  /** Whether it is not certain that this is the series of the show. */
  isGuess: boolean;
}

/** Why a series was not removed, or may not have been. */
export interface RemovalProblem {
  message: string;
  isOutcomeUnknown: boolean;
}

/** Removes whole series from Sonarr, after asking. It outlives the dialog, which the browser can close at any time. */
@Injectable({ providedIn: "root" })
export class RemoveSeries {
  private readonly api = inject(Api);
  private readonly connections = inject(Connections);
  private readonly dialog = inject(MatDialog);
  private readonly parts = inject(PageParts);
  private readonly notices = inject(Notices);
  private readonly addShow = inject(AddShow);

  async open(show: ListedShow): Promise<void> {
    const series = seriesOf(show.match);
    if (!series || this.addShow.removalProblem(show)) return;
    const { tvdbId } = series;
    const part = await this.parts.load(() => import("./remove-dialog"));
    // Something else, such as this for another show, was opened meanwhile.
    if (!part || this.dialog.openDialogs.length > 0) return;
    this.dialog.open<unknown, RemoveDialogData>(part.RemoveDialog, {
      data: { tvdbId, name: nameOf(show), isGuess: needsReview(show) },
      width: "480px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: ".cancel",
    });
  }

  /** Sonarr doesn't have the series any more. */
  finish(tvdbId: number, message: string): void {
    this.addShow.forgetSeries(tvdbId);
    this.notices.info(message);
  }

  /**
   * Remove a series, and say so once it is done.
   *
   * @param isAsking Whether the dialog is still there to show a problem. Otherwise, a notice does.
   * @returns What went wrong, if anything.
   */
  async remove(
    { tvdbId, name }: RemoveDialogData,
    deleteFiles: boolean,
    isAsking: () => boolean
  ): Promise<RemovalProblem | undefined> {
    try {
      const { message } = await firstValueFrom(this.api.removeSeries(tvdbId, deleteFiles));
      this.finish(tvdbId, message);
      return undefined;
    } catch (error) {
      const problem = describeError(error);
      const { status, isFromServer } = problem;
      const isUnknown = isOutcomeUnknown(problem);
      const advice = isUnknown && !isFromServer ? " Check Sonarr before trying again." : "";
      const series = `the series of “${name}” was`;
      const what = isUnknown ? `It is not known whether ${series} removed.` : `T${series.slice(1)} not removed.`;
      const message = `${what} ${problem.message}${advice}`;
      // With 401, the sign-in page has already opened.
      if (!isAsking() && status !== 401) this.notices.error(message);
      if (status === 0 || status >= 500) void this.connections.load(true);
      return { message, isOutcomeUnknown: isUnknown };
    }
  }
}
