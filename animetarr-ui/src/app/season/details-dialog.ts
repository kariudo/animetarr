import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";

import { type Named, nameOf, seasonTextOf, type ShowText, textOf } from "./heading";
import { detailsOf, linksOf, otherTitlesOf } from "./show-details";
import { ShowDialogs } from "./show-dialogs";
import { matchLinkOf, seriesOf, trailerIdOf } from "./show-view";

export interface DetailsData {
  show: Named;
  /** Whether to open the text about the season. */
  withSeason: boolean;
}

/** Everything that is known of a show, most of it from AniList. */
@Component({
  selector: "app-details-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  templateUrl: "./details-dialog.html",
  styleUrl: "./details-dialog.scss",
})
export class DetailsDialog {
  protected readonly dialogs = inject(ShowDialogs);
  private readonly data = inject<DetailsData>(MAT_DIALOG_DATA);
  protected readonly show = this.data.show;
  private readonly media = this.show.media;

  protected readonly title = nameOf(this.show);
  protected readonly otherTitles = otherTitlesOf(this.media, this.title);
  protected readonly description = textOf(this.show);
  /** What the text is about, if that isn't the show itself. */
  protected readonly subject = subjectOf(this.show, this.description);
  protected readonly season = seasonTextOf(this.show);
  protected readonly isSeasonOpen = this.data.withSeason || (this.season && !this.season.isSpoiler && !this.season.isRetelling);
  protected readonly details = detailsOf(this.media);
  protected readonly links = linksOf(this.media);
  protected readonly cover = this.media.coverImage?.extraLarge;
  protected readonly hasTrailer = trailerIdOf(this.media) !== undefined;
}

function subjectOf({ match }: Named, { source, isSuggestion }: ShowText): string {
  if (source === "AniList") return "";
  const kind = seriesOf(match) ? "series" : "movie";
  if (isSuggestion) return `, about the suggested ${kind} “${matchLinkOf(match)?.title ?? ""}”`;
  return kind === "series" ? ", about the whole series" : "";
}
