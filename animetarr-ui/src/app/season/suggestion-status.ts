import { Component, inject, output } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";

import { Browse } from "./browse";
import { SeasonStore } from "./season-store";

/** Says why there are no suggestions yet, or that they can still change. Nothing if they are ready. */
@Component({
  selector: "app-suggestion-status",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule],
  template: `
    @let state = store.suggestions();
    @switch (state?.status) {
      @case ("preparing") {
        @if (state?.status === "preparing") {
          <div class="banner">
            <mat-icon svgIcon="info" aria-hidden="true" />
            <div class="text">
              <p>
                Finding out what the anime in your library are like: {{ state.known.toLocaleString("en") }} of
                {{ state.total.toLocaleString("en") }} shows. The first time, this takes a few minutes. You can do something else
                meanwhile.
              </p>
              @if (state.problem; as problem) {
                <p>It takes longer now. {{ problem }}</p>
              }
              <mat-progress-bar
                mode="determinate"
                aria-label="Suggestions being prepared"
                [value]="(100 * state.known) / state.total"
              />
            </div>
          </div>
        }
      }
      @case ("not-enough") {
        @if (state?.status === "not-enough") {
          <div class="banner">
            <mat-icon svgIcon="info" aria-hidden="true" />
            <p>
              There are no suggestions yet. They need at least {{ state.needed }} anime in Sonarr and Radarr, and
              {{ state.libraryCount === 1 ? "1 was" : state.libraryCount + " were" }} found there.
            </p>
          </div>
        }
      }
      @case ("unavailable") {
        @if (state?.status === "unavailable") {
          <div class="banner">
            <mat-icon svgIcon="cloud-off" aria-hidden="true" />
            <p>There are no suggestions now, because it is not known what is in your library. {{ state.message }}</p>
            <button mat-button type="button" (click)="store.reload()">Try again</button>
          </div>
        }
      }
    }
    @if (browse.hasNewOrder()) {
      <div class="banner" role="status">
        <mat-icon svgIcon="refresh" aria-hidden="true" />
        <p>There are newer suggestions, which change the order.</p>
        <button mat-button type="button" (click)="browse.updateOrder(); updated.emit()">Sort again</button>
      </div>
    }
  `,
  styles: `
    .text {
      flex: 1;
      min-width: 0;
    }
    mat-progress-bar {
      margin-top: 8px;
    }
  `,
  styleUrl: "./banner.scss",
})
export class SuggestionStatus {
  protected readonly store = inject(SeasonStore);
  protected readonly browse = inject(Browse);
  /** The list has another order now, and what was pressed is gone. */
  readonly updated = output();
}
