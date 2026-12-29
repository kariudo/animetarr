import { Component, computed, inject, input, output } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";

import { Browse } from "./browse";
import { countOf, TABS } from "./show-list";

const names = new Intl.ListFormat("en", { type: "disjunction" });

/** Says why a list is empty, and offers what would fill it. */
@Component({
  selector: "app-no-matches",
  imports: [MatButtonModule, MatIconModule, RouterLink],
  template: `
    <mat-icon svgIcon="search-off" aria-hidden="true" />
    @if (reasons().length > 0) {
      <h2>No {{ tab().many }} match</h2>
      <p>{{ season() }} has {{ total() }}, hidden by {{ reasonNames() }}.</p>
    } @else {
      <h2>No {{ tab().many }}</h2>
      <p>
        There are no {{ tab().many }} in {{ season()
        }}{{ browse.list().away.hidden + browse.list().away.blocked > 0 ? ", except what you have hidden or blocked" : "" }}.
      </p>
    }
    @if (browse.foundInHiddenTabs(); as found) {
      <p>The search has found {{ found }}. <a routerLink="/settings">Choose the tabs in the settings</a></p>
    }
    <div class="ways">
      @for (way of ways(); track way.label) {
        <button mat-stroked-button type="button" (click)="way.go(); changed.emit()">{{ way.label }}</button>
      }
      @if (canClearAll()) {
        <button mat-flat-button type="button" (click)="clearAll()">Clear search and filters</button>
      }
    </div>
  `,
  styleUrl: "./no-matches.scss",
})
export class NoMatches {
  protected readonly browse = inject(Browse);

  /** Such as "Fall 2026". */
  readonly season = input.required<string>();
  /** Something was pressed, which is about to disappear. */
  readonly changed = output();

  protected readonly tab = computed(
    () => TABS.find(({ key }) => key === this.browse.options().tab) ?? TABS[0]
  );
  protected readonly total = computed(() => countOf(this.browse.list().total, this.tab().key));

  /** Everything that hides a show of this tab. */
  protected readonly reasons = computed(() => {
    const { hiddenBy } = this.browse.list();
    return [
      {
        name: `the search for “${this.browse.query().trim()}”`,
        action: "Clear the search",
        go: () => this.browse.query.set(""),
        ...hiddenBy.query,
        isCountry: false,
      },
      ...this.browse.active().flatMap(({ condition, name, clear }) =>
        condition && condition !== "countries"
          ? [{ name: `“${name}”`, action: `Clear “${name}”`, go: clear, ...hiddenBy[condition], isCountry: false }]
          : []
      ),
      // Last, since that is how it reads best.
      ...this.browse.active().flatMap(({ condition, clear }) =>
        condition === "countries"
          ? [{ name: "their country", action: "Show all countries", go: clear, ...hiddenBy.countries, isCountry: true }]
          : []
      ),
    ].filter(({ all }) => all > 0);
  });
  protected readonly reasonNames = computed(() => names.format(this.reasons().map(({ name }) => name)));

  protected readonly ways = computed(() => {
    const { tabs } = this.browse.list();
    const isNarrowed = this.reasons().some(({ isCountry }) => !isCountry) || this.browse.query().trim() !== "";
    return [
      // What was looked for may be of another kind.
      ...this.browse.tabs().filter(({ key }) => isNarrowed && tabs[key] > 0).map(({ key }) => ({
        label: `See ${countOf(tabs[key], key)}`,
        go: () => this.browse.prefer({ tab: key }),
      })),
      // Or only from a country that is hidden.
      ...(isNarrowed ? this.browse.foreignTabs() : []).map(({ tab, count, from, keys }) => ({
        label: `See ${countOf(count, tab)} from ${from}`,
        go: () => this.browse.visit(tab, keys),
      })),
      // What would help on its own.
      ...this.reasons()
        .filter(({ alone }) => alone > 0)
        .map(({ action, alone, go }) => ({ label: `${action} (${alone})`, go })),
    ];
  });
  protected readonly canClearAll = computed(() => this.reasons().length > 1);

  protected clearAll(): void {
    this.browse.query.set("");
    this.browse.clearFilters();
    this.changed.emit();
  }
}
