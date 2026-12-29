import { Component, computed, input, linkedSignal } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";

import { fitOf, type ListedShow } from "./show-view";

let nextId = 0;

/** Says why a show is suggested: the main reason in one line, which opens the others. Nothing if there is no reason. */
@Component({
  selector: "app-suggestion-note",
  imports: [MatIconModule],
  template: `
    @if (show().suggestion?.isDismissed) {
      <p>You said that this is not for you.</p>
    } @else if (fit(); as fit) {
      @if (isFull()) {
        <p class="line">
          <span class="level" aria-hidden="true">
            @for (step of steps; track step) {
              <span [class.on]="step <= fit.level"></span>
            }
          </span>
          <span class="label">{{ fit.label }}</span>
        </p>
      } @else {
        <button
          class="line"
          type="button"
          [title]="fit.label"
          [attr.aria-expanded]="isOpen()"
          [attr.aria-controls]="isOpen() ? id : null"
          (click)="isOpen.set(!isOpen())"
        >
          <span class="level" aria-hidden="true">
            @for (step of steps; track step) {
              <span [class.on]="step <= fit.level"></span>
            }
          </span>
          @if (isOpen()) {
            <span class="label">{{ fit.label }}</span>
          } @else {
            <span class="cdk-visually-hidden">{{ fit.label }}:&ngsp;</span><span class="main">{{ reasons()[0] }}</span>
            @if (reasons().length > 1) {
              &ngsp;<span class="more">+{{ reasons().length - 1 }}<span class="cdk-visually-hidden"> more</span></span>
            }
          }
          <mat-icon svgIcon="chevron-right" aria-hidden="true" />
        </button>
      }
      @if (isFull() || isOpen()) {
        <ul [id]="id">
          @for (reason of reasons(); track $index) {
            <li>{{ reason }}</li>
          }
        </ul>
      }
    }
  `,
  styleUrl: "./suggestion-note.scss",
  host: { "[class.none]": "!fit() && !show().suggestion?.isDismissed" },
})
export class SuggestionNote {
  readonly show = input.required<ListedShow>();
  /** Whether all of it is there at once. */
  readonly isFull = input(false);

  protected readonly id = `suggestion-${nextId++}`;
  protected readonly steps = [1, 2, 3];
  protected readonly isOpen = linkedSignal(() => this.isFull());
  protected readonly fit = computed(() => fitOf(this.show()));
  protected readonly reasons = computed(() => this.show().suggestion?.reasons ?? []);
}
