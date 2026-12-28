import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";

import { type Named, nameOf, textOf } from "./heading";
import { detailsOf, linksOf, otherTitlesOf } from "./show-details";
import { ShowDialogs } from "./show-dialogs";
import { trailerIdOf } from "./show-view";

/** Everything that AniList says about a show. */
@Component({
  selector: "app-details-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  templateUrl: "./details-dialog.html",
  styleUrl: "./details-dialog.scss",
})
export class DetailsDialog {
  protected readonly dialogs = inject(ShowDialogs);
  protected readonly show = inject<Named>(MAT_DIALOG_DATA);
  private readonly media = this.show.media;

  protected readonly title = nameOf(this.show);
  protected readonly otherTitles = otherTitlesOf(this.media, this.title);
  protected readonly description = textOf(this.show);
  protected readonly details = detailsOf(this.media);
  protected readonly links = linksOf(this.media);
  protected readonly cover = this.media.coverImage?.extraLarge;
  protected readonly hasTrailer = trailerIdOf(this.media) !== undefined;
}
