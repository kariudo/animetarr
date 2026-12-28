import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import type { Media } from "@api";

import { detailsOf, linksOf, otherTitlesOf } from "./show-details";
import { ShowDialogs } from "./show-dialogs";
import { descriptionOf, titleOf, trailerIdOf } from "./show-view";

/** Everything that AniList says about a show. */
@Component({
  selector: "app-details-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  templateUrl: "./details-dialog.html",
  styleUrl: "./details-dialog.scss",
})
export class DetailsDialog {
  protected readonly dialogs = inject(ShowDialogs);
  protected readonly media = inject<Media>(MAT_DIALOG_DATA);

  protected readonly title = titleOf(this.media).main;
  protected readonly otherTitles = otherTitlesOf(this.media);
  protected readonly description = descriptionOf(this.media);
  protected readonly details = detailsOf(this.media);
  protected readonly links = linksOf(this.media);
  protected readonly cover = this.media.coverImage?.extraLarge;
  protected readonly hasTrailer = trailerIdOf(this.media) !== undefined;
}
