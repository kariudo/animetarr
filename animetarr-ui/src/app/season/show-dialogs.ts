import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { PageParts } from "../core/page-parts";
import type { Named } from "./heading";

/** Opens what there is to see of a show, each of which is loaded when it is needed. */
@Injectable({ providedIn: "root" })
export class ShowDialogs {
  private readonly dialog = inject(MatDialog);
  private readonly parts = inject(PageParts);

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

  /** Also from the details, which then stay below it. */
  async openTrailer(show: Named): Promise<void> {
    const opened = this.dialog.openDialogs.length;
    const part = await this.parts.load(() => import("./trailer-dialog"));
    if (!part || this.dialog.openDialogs.length !== opened) return;
    this.dialog.open<unknown, Named>(part.TrailerDialog, {
      data: show,
      width: "960px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
  }
}
