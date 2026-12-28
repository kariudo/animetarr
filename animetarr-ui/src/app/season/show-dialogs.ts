import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import type { Media } from "@api";

import { IS_FRAMED } from "../core/framed";
import { PageParts } from "../core/page-parts";
import { trailerIdOf } from "./show-view";

/** Opens what there is to see of a show, each of which is loaded when it is needed. */
@Injectable({ providedIn: "root" })
export class ShowDialogs {
  private readonly dialog = inject(MatDialog);
  private readonly parts = inject(PageParts);
  private readonly isFramed = inject(IS_FRAMED);

  async openDetails(media: Media): Promise<void> {
    const part = await this.parts.load(() => import("./details-dialog"));
    // Something else, such as this for another show, was opened meanwhile.
    if (!part || this.dialog.openDialogs.length > 0) return;
    this.dialog.open<unknown, Media>(part.DetailsDialog, {
      data: media,
      width: "640px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
  }

  /**
   * For the link to a search on YouTube. A dashboard may keep that from opening,
   * so in a frame a dialog has the link, to copy it.
   */
  lookForTrailer(event: Event, media: Media): void {
    if (!this.isFramed) return;
    event.preventDefault();
    void this.openTrailer(media);
  }

  /** Also from the details, which then stay below it. */
  async openTrailer(media: Media): Promise<void> {
    const opened = this.dialog.openDialogs.length;
    const part = await this.parts.load(() => import("./trailer-dialog"));
    if (!part || this.dialog.openDialogs.length !== opened) return;
    this.dialog.open<unknown, Media>(part.TrailerDialog, {
      data: media,
      width: trailerIdOf(media) ? "960px" : "480px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
  }
}
