import { computed, effect, inject, Injectable, linkedSignal, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, type ParamMap, type Params, Router } from "@angular/router";
import type { Country, PreferencesChange, Tab } from "@api";

import { Preferences } from "../core/preferences";
import { headingOf } from "./heading";
import { SeasonStore } from "./season-store";
import {
  arrange,
  type Condition,
  COUNTRIES,
  countOf,
  KINDS,
  type ListOptions,
  POPULARITIES,
  SCORES,
  SORTS,
  TABS,
  VIEWS,
} from "./show-list";
import type { ListedShow } from "./show-view";

/** How long after the last key a search goes to the address. Browsers limit how often that may change. */
const TYPING_MS = 300;

/** What only lasts as long as the address has it. */
export interface Filters extends Pick<ListOptions, "genres" | "score" | "popularity" | "kind" | "view"> {
  /** Also list what still airs from earlier seasons. */
  earlier: boolean;
}

/** A filter that is in use. */
export interface ActiveFilter {
  /** Nothing if it hides no show. */
  condition?: Exclude<Condition, "tab">;
  name: string;
  clear: () => void;
}

const NO_FILTERS: Filters = {
  genres: [],
  score: undefined,
  popularity: undefined,
  kind: undefined,
  view: undefined,
  earlier: false,
};

/**
 * What the user has chosen to see of a season. It is kept in the address, so
 * links and the back button work.
 *
 * The tab, the order, the countries and whether to hide what was added are a
 * matter of taste. They are also remembered on the server, and go into every
 * address that lacks them. The rest is for finding something now: a score that
 * was asked for once would empty the next season, which has none yet.
 *
 * Provided by the page, so it ends with it.
 */
@Injectable()
export class Browse {
  private readonly router = inject(Router);
  private readonly preferences = inject(Preferences);
  private readonly store = inject(SeasonStore);

  private readonly address = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  private readonly fromAddress = computed(() => read(this.address()));

  /** What is being typed, which the address gets a little later. */
  readonly query = signal("");
  private written = "";
  private typing?: ReturnType<typeof setTimeout>;

  readonly options = computed(
    (): ListOptions & Filters => ({
      ...this.preferences.saved(),
      ...this.fromAddress().remembered,
      ...this.fromAddress().filters,
      query: this.query(),
    }),
    // The address can change without changing what it says.
    { equal: (one, other) => JSON.stringify(one) === JSON.stringify(other) }
  );

  /** Whether it is known what to show, so that nothing changes its place later. */
  readonly isReady = computed(
    () => this.preferences.state() !== "loading" || this.missing().length === 0
  );

  readonly list = computed(() => arrange(this.store.shows(), this.options(), this.kept()));

  /** Shows that were dealt with, and stay until something else is listed. */
  private readonly kept = linkedSignal<unknown, ReadonlyMap<number, string>>({
    source: () => [this.options(), this.store.season()],
    computation: () => new Map(),
  });

  /** Leave a show in its place until something else is listed. */
  keep(show: ListedShow): void {
    const { id } = show.media;
    this.kept.update((kept) => (kept.has(id) ? kept : new Map([...kept, [id, headingOf(show).title]])));
  }

  /** What is remembered, but not in the address. */
  private readonly missing = computed(() => {
    const { tab, sort, countries, hideAdded } = this.fromAddress().remembered;
    return Object.entries({ tab, sort, countries, hideAdded }).flatMap(([key, value]) =>
      value === undefined ? [key] : []
    );
  });

  /**
   * Another page may still be loading, such as the one to sign in. Changing the
   * address now would keep the user from getting there.
   */
  private readonly isLeaving = computed(() => this.router.currentNavigation() !== null);

  constructor() {
    void this.preferences.load();
    effect(() => {
      const query = this.address().get("q") ?? "";
      // Not what was typed here, since more may have been typed after it.
      if (query === this.written) return;
      this.written = query;
      clearTimeout(this.typing);
      this.query.set(query);
    });
    effect((onCleanup) => {
      const query = this.query();
      if (query.trim() === this.written || this.isLeaving()) return;
      this.typing = setTimeout(() => {
        this.written = query.trim();
        this.go({ q: this.written || null }, true);
      }, TYPING_MS);
      onCleanup(() => clearTimeout(this.typing));
    });
    // Otherwise, going back would show what was remembered last, not what was there.
    effect(() => {
      if (this.preferences.state() !== "known" || this.missing().length === 0 || this.isLeaving()) return;
      const all = write({ ...untracked(this.preferences.saved), ...this.fromAddress().remembered });
      untracked(() => this.go(all, true));
    });
  }

  /** Change what is remembered, for every season and device. */
  prefer(change: PreferencesChange): void {
    this.preferences.change(change);
    this.go(write(change));
  }

  /** For a link, which changes the address by itself. */
  remember(change: PreferencesChange): void {
    this.preferences.change(change);
  }

  /** Change what is only for now. */
  filter(change: Partial<Filters>): void {
    this.go(write(change));
  }

  /** Those of the hidden productions that the list has, and those that are only shown for now. */
  readonly foreign = computed(() => {
    const { countries } = this.options();
    const usual = this.preferences.saved().countries;
    const some = (keys: readonly Country[]) => productionsOf(this.list().countries, keys);
    const every = COUNTRIES.map(({ key }) => key);
    return {
      hidden: some(every.filter((key) => !countries.includes(key))),
      extra: some(countries.filter((key) => !usual.includes(key))),
    };
  });

  /** Tabs that only have something from the hidden countries. */
  readonly foreignTabs = computed(() => {
    const { tabs, foreign } = this.list();
    return TABS.filter(({ key }) => key !== this.options().tab && tabs[key] === 0)
      .map(({ key }) => ({ tab: key, ...productionsOf(foreign[key]) }))
      .filter(({ count }) => count > 0);
  });

  /** Other tabs where the search has found something. Only two, since the tabs have all of the counts. */
  readonly foundElsewhere = computed(() => {
    const { tabs } = this.list();
    const isSearching = this.query().trim() !== "";
    return TABS.filter(({ key }) => isSearching && key !== this.options().tab && tabs[key] > 0)
      .slice(0, 2)
      .map(({ key, name }) => ({ key, name, count: tabs[key] }));
  });

  /**
   * One click, and only for now: it doesn't change what is remembered. That is
   * chosen among the filters.
   */
  showForeign(): void {
    this.go(write({ countries: [...this.options().countries, ...this.foreign().hidden.keys] }));
  }

  /** Go to another tab, and show these countries there, which is only for now. */
  visit(tab: Tab, countries: readonly Country[]): void {
    this.preferences.change({ tab });
    this.go(write({ tab, countries: [...this.options().countries, ...countries] }));
  }

  /**
   * Show or hide a country from now on. Others that are only shown for now stay
   * in the list, but are not remembered with it.
   */
  toggleCountry(country: Country): void {
    const current = this.options().countries;
    const usual = this.preferences.saved().countries;
    const isWanted = !current.includes(country);
    const change = (countries: readonly Country[]) =>
      isWanted ? [...countries, country] : countries.filter((other) => other !== country);
    // Something has to be left to remember.
    if (usual.includes(country) !== isWanted && change(usual).length > 0) {
      const countries = COUNTRIES.map(({ key }) => key).filter((key) => change(usual).includes(key));
      this.preferences.change({ countries });
    }
    this.go(write({ countries: change(current) }));
  }

  hideForeign(): void {
    this.go(write({ countries: this.preferences.saved().countries }));
  }

  readonly active = computed((): ActiveFilter[] => {
    const { genres, score, popularity, kind, view, hideAdded, earlier } = this.options();
    const filters: (ActiveFilter | false)[] = [
      view !== undefined && {
        condition: "view",
        name: nameOf(VIEWS, view),
        clear: () => this.filter({ view: undefined }),
      },
      genres.length > 0 && {
        condition: "genres",
        name: genres.join(" or "),
        clear: () => this.filter({ genres: [] }),
      },
      score !== undefined && {
        condition: "score",
        name: `Score ${score}% or more`,
        clear: () => this.filter({ score: undefined }),
      },
      popularity !== undefined && {
        condition: "popularity",
        name: `${popularity.toLocaleString("en")} users or more`,
        clear: () => this.filter({ popularity: undefined }),
      },
      kind !== undefined && {
        condition: "kind",
        name: nameOf(KINDS, kind),
        clear: () => this.filter({ kind: undefined }),
      },
      hideAdded && {
        condition: "hideAdded",
        name: "Not added yet",
        clear: () => this.prefer({ hideAdded: false }),
      },
      earlier && {
        name: "With earlier seasons",
        clear: () => this.filter({ earlier: false }),
      },
    ];
    return filters.filter((filter) => filter !== false);
  });

  /** All but the search and the countries, each of which has its own button. */
  clearFilters(): void {
    if (this.options().hideAdded) this.preferences.change({ hideAdded: false });
    this.go(write({ ...NO_FILTERS, hideAdded: false }));
  }

  /** Such as "12 movies". */
  readonly count = computed(() => countOf(this.list().shows.length, this.options().tab));

  private go(queryParams: Params, replaceUrl = false): void {
    void this.router.navigate([], { queryParams, queryParamsHandling: "merge", replaceUrl });
  }
}

/** What there is from some countries, in words. */
function productionsOf(count: Record<Country, number>, keys: readonly Country[] = COUNTRIES.map(({ key }) => key)) {
  const listed = COUNTRIES.filter(({ key }) => keys.includes(key) && count[key] > 0);
  return {
    count: listed.reduce((sum, { key }) => sum + count[key], 0),
    keys: listed.map(({ key }) => key),
    from: listed.map(({ key, name }) => (key === "other" ? "elsewhere" : name)).join(" and "),
  };
}

const nameOf = <K extends string>(items: readonly { key: K; name: string }[], key: K) =>
  items.find((item) => item.key === key)?.name ?? key;

const known = <K extends string>(items: readonly { key: K }[], value: string | null): K | undefined =>
  items.find(({ key }) => key === value)?.key;

/** An address can be typed by hand, so what makes no sense in it is ignored. */
function read(address: ParamMap): { remembered: PreferencesChange; filters: Filters } {
  const listOf = (name: string) => address.get(name)?.split(",").filter(Boolean) ?? [];
  const numberIn = (allowed: readonly number[], name: string) =>
    allowed.find((value) => String(value) === address.get(name));

  const chosen = listOf("country");
  const countries = COUNTRIES.map(({ key }) => key).filter((key) => chosen.includes(key));
  const added = address.get("added");
  const remembered: PreferencesChange = {};
  const tab = known(TABS, address.get("tab"));
  const sort = known(SORTS, address.get("sort"));
  // Only what is there, since this goes over what is remembered.
  if (tab) remembered.tab = tab;
  if (sort) remembered.sort = sort;
  if (countries.length > 0) remembered.countries = countries;
  if (added === "hide" || added === "show") remembered.hideAdded = added === "hide";
  return {
    remembered,
    filters: {
      genres: listOf("genre"),
      score: numberIn(SCORES, "score"),
      popularity: numberIn(POPULARITIES, "popularity"),
      kind: known(KINDS, address.get("kind")),
      view: known(VIEWS, address.get("view")),
      earlier: address.get("earlier") === "show",
    },
  };
}

/** The part of an address for these choices. Null removes one from it. */
function write(change: PreferencesChange & Partial<Filters>): Params {
  const params: Params = {};
  if (change.tab) params["tab"] = change.tab;
  if (change.sort) params["sort"] = change.sort;
  if (change.countries) {
    const { countries } = change;
    params["country"] = COUNTRIES.map(({ key }) => key)
      .filter((key) => countries.includes(key))
      .join(",");
  }
  if (change.hideAdded !== undefined) params["added"] = change.hideAdded ? "hide" : "show";
  if (change.genres) params["genre"] = change.genres.join(",") || null;
  if ("score" in change) params["score"] = change.score ?? null;
  if ("popularity" in change) params["popularity"] = change.popularity ?? null;
  if ("kind" in change) params["kind"] = change.kind ?? null;
  if ("view" in change) params["view"] = change.view ?? null;
  if (change.earlier !== undefined) params["earlier"] = change.earlier ? "show" : null;
  return params;
}
