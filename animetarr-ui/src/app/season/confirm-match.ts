import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import type { ShowResult } from "@api";

import { matchTitleOf, noteOn, seriesOf, startOf, titleOf, tvdbLink } from "./show-view";

/** Asks whether a doubtful match is right. Closes with true if so. */
@Component({
  selector: "app-confirm-match",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>Is this the same show?</h2>
    <mat-dialog-content>
      <dl>
        <div>
          <dt>On AniList</dt>
          <dd>{{ title.main }}</dd>
          <dd class="extra">{{ start }}</dd>
        </div>
        <div>
          <dt>On TheTVDB</dt>
          <dd>
            @if (series) {
              <a target="_blank" rel="noopener" [href]="link(series)"
                >{{ matchTitle }}<mat-icon svgIcon="open-in-new" aria-label="opens in a new tab"
              /></a>
            }
          </dd>
          <dd class="extra">{{ season }}</dd>
        </div>
      </dl>
      @if (note) {
        <h3>Animetarr is {{ note.confidence }}% sure</h3>
        <ul>
          @for (reason of note.reasons; track $index) {
            <li>{{ reason }}</li>
          }
        </ul>
      }
      <!-- Choosing which season to add belongs here, once the UI can add single seasons. -->
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" [mat-dialog-close]="false">Cancel</button>
      <button mat-flat-button type="button" [mat-dialog-close]="true">Yes, add it</button>
    </mat-dialog-actions>
  `,
  styles: `
    dl {
      display: grid;
      gap: 12px;
      margin: 0 0 20px;
    }
    dl > div {
      padding: 14px 16px;
      border-radius: 14px;
      background: var(--mat-sys-surface-container-highest);
    }
    dt {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--mat-sys-on-surface-variant);
    }
    dd {
      margin: 2px 0 0;
      font-size: 1.0625rem;
      font-weight: 600;
      color: var(--mat-sys-on-surface);
    }
    .extra {
      font-size: 0.875rem;
      font-weight: 400;
      color: var(--mat-sys-on-surface-variant);
    }
    mat-icon {
      width: 16px;
      height: 16px;
      margin-left: 4px;
      vertical-align: -2px;
    }
    h3 {
      margin: 0 0 6px;
      font-size: 1rem;
      font-weight: 600;
      color: var(--app-warn);
    }
    ul {
      margin: 0;
      padding-left: 20px;
    }
  `,
})
export class ConfirmMatch {
  private readonly show = inject<ShowResult>(MAT_DIALOG_DATA);

  protected readonly title = titleOf(this.show.media);
  protected readonly start = startOf(this.show.media);
  protected readonly series = seriesOf(this.show.match);
  protected readonly matchTitle = matchTitleOf(this.show.match);
  protected readonly note = noteOn(this.show.match);
  protected readonly link = tvdbLink;
  protected readonly season = describeSeason(this.series?.season);
}

function describeSeason(season: number | null | undefined): string {
  if (season === undefined || season === null) return "Season unknown";
  return season === 0 ? "One of its specials" : `Season ${season}`;
}
