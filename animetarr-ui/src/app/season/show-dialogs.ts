import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";

import { IS_FRAMED } from "../core/framed";
import { PageParts } from "../core/page-parts";
import type { Named } from "./heading";
import { trailerIdOf } from "./show-view";

/** Opens what there is to see of a show, each of which is loaded when it is needed. */
@Injectable({ providedIn: "root" })
export class ShowDialogs {
  private readonly dialog = inject(MatDialog);
  private readonly parts = inject(PageParts);
  private readonly isFramed = inject(IS_FRAMED);

  async openDetails(show: Named): Promise<void> {
    const part = await this.parts.load(() => import("./details-dialog"));
    // Something else, such as this for another show, was opened meanwhile.
    if (!part || this.dialog.openDialogs.length > 0) return;
    this.dialog.open<unknown, Named>(part.DetailsDialog, {
      data: show,
      width: "640px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
  }

  /**
   * For the link to a search on YouTube. A dashboard may keep that from opening,
   * so in a frame a dialog has the link, to copy it.
   */
  lookForTrailer(event: Event, show: Named): void {
    if (!this.isFramed) return;
    event.preventDefault();
    void this.openTrailer(show);
  }

  /** Also from the details, which then stay below it. */
  async openTrailer(show: Named): Promise<void> {
    const opened = this.dialog.openDialogs.length;
    const part = await this.parts.load(() => import("./trailer-dialog"));
    if (!part || this.dialog.openDialogs.length !== opened) return;
    this.dialog.open<unknown, Named>(part.TrailerDialog, {
      data: show,
      width: trailerIdOf(show.media) ? "960px" : "480px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
  }
}
