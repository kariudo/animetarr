import { Component, ElementRef, inject, input } from "@angular/core";

/**
 * A button to turn a filter on and off, with the filter as its content, or a
 * link to one of several lists. A count has its own part of the chip, but the
 * whole chip is still one button. A filter with a count needs a label for screen
 * readers, which says what is counted.
 */
@Component({
  selector: "button[app-chip], a[app-chip]",
  template: `
    <span class="label"><ng-content /></span>
    @if (count() !== undefined) {
      &ngsp;<span class="count" [class.none]="count() === 0">{{ count() }}</span>
    }
  `,
  styleUrl: "./chip.scss",
  host: {
    "[class.on]": "isOn()",
    "[attr.aria-pressed]": "isLink ? null : isOn()",
    "[attr.aria-current]": "isLink && isOn() ? 'page' : null",
  },
})
export class Chip {
  protected readonly isLink = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement instanceof HTMLAnchorElement;
  readonly isOn = input.required<boolean>();
  readonly count = input<number>();
}
