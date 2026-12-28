import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";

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

/** Removes whole series from Sonarr, after asking. */
@Injectable({ providedIn: "root" })
export class RemoveSeries {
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
    const dialog = this.dialog.open<unknown, RemoveDialogData, string>(part.RemoveDialog, {
      data: { tvdbId, name: nameOf(show), isGuess: needsReview(show) },
      width: "480px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: ".cancel",
    });
    const message = await firstValueFrom(dialog.afterClosed());
    if (message === undefined || message === "") return;
    this.addShow.forgetSeries(tvdbId);
    this.notices.info(message);
  }
}
