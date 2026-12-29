import { afterRenderEffect, Component, DestroyRef, ElementRef, inject, signal, viewChild } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";

import { Browse } from "./browse";
import { Chip } from "./chip";
import { FilterPanel } from "./filter-panel";
import { SuggestionQueue } from "./suggestion-queue";

/** The tabs, the search and the order, with the filters behind a button. */
@Component({
  selector: "app-browse-bar",
  imports: [Chip, FilterPanel, MatIconModule, RouterLink],
  templateUrl: "./browse-bar.html",
  styleUrl: "./browse-bar.scss",
})
export class BrowseBar {
  protected readonly browse = inject(Browse);
  protected readonly queue = inject(SuggestionQueue);
  protected readonly isOpen = signal(false);

  /** Whether there are tabs out of sight, on which side. */
  protected readonly hidden = signal({ before: false, after: false }, {
    equal: (one, other) => one.before === other.before && one.after === other.after,
  });

  private readonly tabList = viewChild.required<ElementRef<HTMLElement>>("tabList");
  private readonly entrance = viewChild<ElementRef<HTMLElement>>("entrance");
  private readonly filterButton = viewChild.required<ElementRef<HTMLElement>>("filterButton");

  constructor() {
    afterRenderEffect(() => this.showCurrent());
    // With the window, and with the numbers in the tabs.
    const observer = new ResizeObserver(() => {
      this.showCurrent();
      this.measure();
    });
    afterRenderEffect(() => {
      const list = this.tabList().nativeElement;
      for (const element of [list, ...list.children]) observer.observe(element);
    });
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  /** On a phone the tabs don't fit, and the current one may be out of sight. */
  private showCurrent(): void {
    const index = this.browse.tabs().findIndex(({ key }) => key === this.browse.options().tab);
    const list = this.tabList().nativeElement;
    const tab = list.children.item(index);
    if (!(tab instanceof HTMLElement)) return;
    list.scrollLeft = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
  }

  protected measure(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.tabList().nativeElement;
    this.hidden.set({ before: scrollLeft > 1, after: scrollLeft + clientWidth < scrollWidth - 1 });
  }

  /** @returns Whether there is a way to the suggestions, which then has the focus. */
  focusSuggestions(): boolean {
    const entrance = this.entrance()?.nativeElement;
    entrance?.focus({ preventScroll: true });
    return entrance !== undefined;
  }

  protected close(): void {
    this.isOpen.set(false);
    this.focusFilters();
  }

  /** What was pressed is about to disappear, and the focus with it. */
  protected focusFilters(): void {
    this.filterButton().nativeElement.focus({ preventScroll: true });
  }
}
