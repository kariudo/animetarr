import { Component, input } from "@angular/core";

/**
 * A button to turn a filter on and off, with the filter as its content. A count
 * has its own part of the chip, but the whole chip is still one button. Such a
 * chip needs a label for screen readers, which says what is counted.
 */
@Component({
  selector: "button[app-chip]",
  template: `
    <span class="label"><ng-content /></span>
    @if (count() !== undefined) {
      &ngsp;<span class="count" [class.none]="count() === 0">{{ count() }}</span>
    }
  `,
  styleUrl: "./chip.scss",
  host: { "[attr.aria-pressed]": "isOn()" },
})
export class Chip {
  readonly isOn = input.required<boolean>();
  readonly count = input<number>();
}
