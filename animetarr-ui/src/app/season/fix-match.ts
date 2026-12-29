import { inject, Injectable } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import type { CorrectedShow } from "@api";
import { firstValueFrom } from "rxjs";

import { Notices } from "../core/notices";
import { PageParts } from "../core/page-parts";
import type { AddPlan } from "./add-plans";
import { nameOf } from "./heading";
import { type ListedShow, noteOn } from "./show-view";

export interface FixMatchData {
  show: ListedShow;
  /** The user wants to add it, which needs a match and a season that are certain. */
  isAdding: boolean;
}

export interface FixedMatch {
  /** The show with its new match. */
  show: CorrectedShow;
  /** Whether to add it now. */
  add: boolean;
  /** Which seasons, if it is a series. */
  plan?: AddPlan;
}

/** Lets the user correct what a show is matched to. */
@Injectable({ providedIn: "root" })
export class FixMatch {
  private readonly dialog = inject(MatDialog);
  private readonly notices = inject(Notices);
  private readonly parts = inject(PageParts);

  /**
   * @param isWanted Whether it still makes sense to open it once it is loaded.
   * @returns Undefined if nothing was changed.
   */
  async open(show: ListedShow, isAdding: boolean, isWanted: () => boolean): Promise<FixedMatch | undefined> {
    const part = await this.parts.load(() => import("./match-dialog"));
    // Something else, such as this for another show, was opened meanwhile.
    if (!part || !isWanted() || this.dialog.openDialogs.length > 0) return undefined;
    const dialog = this.dialog.open<unknown, FixMatchData, FixedMatch>(part.MatchDialog, {
      data: { show, isAdding },
      width: "600px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
    const fixed = await firstValueFrom(dialog.afterClosed());
    if (fixed && !fixed.add) this.notices.info(describeChange(nameOf(show), fixed.show));
    return fixed;
  }
}

/** @param name What it was called before, since a new match can change that. */
function describeChange(name: string, { media, match }: CorrectedShow): string {
  const title = `“${name}”`;
  if (match.status === "hidden") return `${title} is hidden now.`;
  const { label, link } = noteOn({ media, match, isReported: false });
  const season = link?.season ? `, ${link.season}` : "";
  return link ? `${title}: ${label.toLowerCase()} “${link.title}”${season}.` : `${title}: ${label.toLowerCase()}.`;
}
