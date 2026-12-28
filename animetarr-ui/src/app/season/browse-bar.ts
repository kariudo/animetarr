import { afterRenderEffect, Component, DestroyRef, ElementRef, inject, signal, viewChild } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";

import { Browse } from "./browse";
import { FilterPanel } from "./filter-panel";
import { countOf, SORTS, TABS } from "./show-list";

/** The tabs, the search and the order, with the filters behind a button. */
@Component({
  selector: "app-browse-bar",
  imports: [FilterPanel, MatIconModule, RouterLink],
  templateUrl: "./browse-bar.html",
  styleUrl: "./browse-bar.scss",
})
export class BrowseBar {
  protected readonly browse = inject(Browse);
  protected readonly tabs = TABS;
  /** What the user doesn't want to see, but may want to look for. */
  protected readonly awayViews = [
    { key: "blocked", name: "blocked" },
    { key: "hidden", name: "hidden" },
  ] as const;
  protected readonly sorts = SORTS;
  protected readonly countOf = countOf;
  protected readonly isOpen = signal(false);

  /** Whether there are tabs out of sight, on which side. */
  protected readonly hidden = signal({ before: false, after: false }, {
    equal: (one, other) => one.before === other.before && one.after === other.after,
  });

  private readonly tabList = viewChild.required<ElementRef<HTMLElement>>("tabList");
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
    const index = TABS.findIndex(({ key }) => key === this.browse.options().tab);
    const list = this.tabList().nativeElement;
    const tab = list.children.item(index);
    if (!(tab instanceof HTMLElement)) return;
    list.scrollLeft = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
  }

  protected measure(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.tabList().nativeElement;
    this.hidden.set({ before: scrollLeft > 1, after: scrollLeft + clientWidth < scrollWidth - 1 });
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
