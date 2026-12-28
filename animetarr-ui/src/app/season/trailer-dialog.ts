import { Clipboard } from "@angular/cdk/clipboard";
import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { DomSanitizer } from "@angular/platform-browser";

import { IS_FRAMED } from "../core/framed";
import { Notices } from "../core/notices";
import { type Named, nameOf } from "./heading";
import { trailerIdOf, trailerSearch, youtubeLink } from "./show-view";

/**
 * Plays a trailer, or tells how to look for one. YouTube is only contacted while
 * this is open, and closing it removes the player, which stops the video.
 *
 * YouTube refuses to play for a page that hides where it is. So this frame, and
 * nothing else, tells it the origin of this server, without the path.
 */
@Component({
  selector: "app-trailer-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>{{ title }}</h2>
    <mat-dialog-content>
      @if (player) {
        <iframe
          referrerpolicy="strict-origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          [title]="'Trailer of ' + title"
          [src]="player"
        ></iframe>
      }
      <p>
        {{ player ? "Some videos only play on YouTube itself." : "AniList has no trailer of it, but YouTube may." }}
        @if (isFramed) {
          If YouTube doesn't open from here, copy the link.
        }
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (isFramed) {
        <button mat-button type="button" (click)="copyLink()">Copy link</button>
      }
      <a mat-button target="_blank" rel="noopener" [href]="link">
        <mat-icon svgIcon="open-in-new" />{{ player ? "Open on YouTube" : "Search on YouTube" }}
      </a>
      <button mat-button mat-dialog-close type="button">Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    iframe {
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      /* YouTube needs this much, and a low window has to show the buttons too. */
      min-height: 200px;
      max-height: max(200px, calc(100dvh - 190px));
      border: 0;
      border-radius: 12px;
      background: #000;
    }
    p {
      margin: 8px 0 0;
      font-size: 0.8125rem;
    }
    @media (max-height: 399px) {
      p {
        display: none;
      }
    }
  `,
})
export class TrailerDialog {
  private readonly clipboard = inject(Clipboard);
  private readonly notices = inject(Notices);
  private readonly show = inject<Named>(MAT_DIALOG_DATA);
  protected readonly title = nameOf(this.show);
  private readonly id = trailerIdOf(this.show.media);
  protected readonly link = this.id ? youtubeLink(this.id) : trailerSearch(this.show.media);
  /**
   * A dashboard may restrict what its frames open, such as Home Assistant does.
   * YouTube refuses to appear in a tab with such restrictions.
   */
  protected readonly isFramed = inject(IS_FRAMED);
  // Safe, because the id has nothing but letters, digits, "-" and "_".
  protected readonly player =
    this.id &&
    inject(DomSanitizer).bypassSecurityTrustResourceUrl(
      `https://www.youtube-nocookie.com/embed/${this.id}?autoplay=1&rel=0`
    );

  protected copyLink(): void {
    const isCopied = this.clipboard.copy(this.link);
    this.notices.info(isCopied ? "The link was copied." : `The link could not be copied. It is ${this.link}`);
  }
}
