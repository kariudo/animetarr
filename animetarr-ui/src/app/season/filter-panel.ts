import { Component, computed, inject, output } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import type { Country } from "@api";

import { Browse } from "./browse";
import { Chip } from "./chip";
import { countOf, COUNTRIES, KINDS, POPULARITIES, SCORES, type View, VIEWS } from "./show-list";

/** All filters. What is chosen applies at once. */
@Component({
  selector: "app-filter-panel",
  imports: [Chip, MatButtonModule, MatCheckboxModule],
  templateUrl: "./filter-panel.html",
  styleUrl: "./filter-panel.scss",
  host: { role: "group", "aria-label": "Filters", "(keydown.escape)": "done.emit()" },
})
export class FilterPanel {
  protected readonly browse = inject(Browse);

  readonly done = output();

  protected readonly countOf = countOf;
  protected readonly countries = COUNTRIES;
  protected readonly kinds = KINDS;
  protected readonly scores = SCORES;
  protected readonly popularities = POPULARITIES;

  /** Also those that this season doesn't have, because they can still be in use. */
  protected readonly genres = computed(() => {
    const listed = this.browse.list().genres;
    const others = this.browse.options().genres.filter((genre) => !listed.includes(genre));
    return [...listed, ...others];
  });
  /** Those with shows, and the current one, which has to have a button to leave it. */
  protected readonly views = computed(() => {
    const { views } = this.browse.list();
    return VIEWS.map((item) => ({ ...item, count: views[item.key] })).filter(
      ({ key, count }) => count > 0 || key === this.browse.options().view
    );
  });

  /** Without any country nothing would be left, so the last one stays. */
  protected isLast(country: Country): boolean {
    const { countries } = this.browse.options();
    return countries.length === 1 && countries.includes(country);
  }

  protected toggleCountry(country: Country): void {
    if (this.isLast(country)) return;
    this.browse.toggleCountry(country);
  }

  protected toggleGenre(genre: string): void {
    this.browse.filter({ genres: toggle(this.browse.options().genres, genre).sort() });
  }

  protected toggleView(view: View): void {
    this.browse.filter({ view: view === this.browse.options().view ? undefined : view });
  }

  /** The first option of a list is "Any". */
  protected choose<T>(items: readonly T[], index: number): T | undefined {
    return items[index - 1];
  }
}

const toggle = <T>(items: readonly T[], item: T): T[] =>
  items.includes(item) ? items.filter((other) => other !== item) : [...items, item];
