import { Component, computed, input, signal } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import type { ShowMatch } from "@api";

import { matchTitleOf, noteOn, seriesOf, tvdbLink } from "./show-view";

let nextId = 0;

/** Says what is doubtful about a match, and why. Empty if nothing is. */
@Component({
  selector: "app-match-note",
  imports: [MatIconModule],
  template: `
    @if (note(); as note) {
      <div class="note {{ note.tone }}">
        <mat-icon [svgIcon]="note.icon" aria-hidden="true" />
        <div class="body">
          <p class="label">
            {{ note.label
            }}@if (note.confidence !== undefined) {<span class="confidence"
              >{{ note.confidence }}%<span class="cdk-visually-hidden"> sure</span></span
            >}
          </p>
          @if (series(); as series) {
            <p class="maybe">
              Maybe <a target="_blank" rel="noopener" [href]="link(series)">{{ title() }}</a>
            </p>
          }
          @if (note.tone === "error") {
            <p>{{ note.reasons[0] }}</p>
          } @else if (note.reasons.length > 0) {
            <button
              type="button"
              [attr.aria-expanded]="isOpen()"
              [attr.aria-controls]="id"
              (click)="isOpen.set(!isOpen())"
            >
              {{ isOpen() ? "Hide the reasons" : "Why?"
              }}<span class="cdk-visually-hidden"> {{ subject() }}</span>
            </button>
            <ul [id]="id" [hidden]="!isOpen()">
              @for (reason of note.reasons; track $index) {
                <li>{{ reason }}</li>
              }
            </ul>
          }
        </div>
      </div>
    }
  `,
  styleUrl: "./match-note.scss",
})
export class MatchNote {
  readonly match = input.required<ShowMatch>();
  /** The title of the show, for screen readers. */
  readonly subject = input.required<string>();

  protected readonly id = `match-reasons-${nextId++}`;
  protected readonly isOpen = signal(false);
  protected readonly note = computed(() => noteOn(this.match()));
  protected readonly series = computed(() => seriesOf(this.match()));
  protected readonly title = computed(() => matchTitleOf(this.match()));
  protected readonly link = tvdbLink;
}
