import { computed, effect, inject, Injectable, linkedSignal, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, type ParamMap, type Params, Router } from "@angular/router";
import type { Country, PreferencesChange, Tab } from "@api";

import { Preferences } from "../core/preferences";
import { SeasonStore } from "./season-store";
import {
  arrange,
  COUNTRIES,
  countOf,
  type FilterCondition,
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
  withHidden: boolean;
  withBlocked: boolean;
  /** Go through the suggestions instead of the list, of all shows or only of new titles. */
  queue?: "all" | "new";
}

/** A filter that is in use: anything but the search that makes a difference to what is listed. */
export interface ActiveFilter {
  /** Nothing if it hides no show. */
  condition?: FilterCondition;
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
  withHidden: false,
  withBlocked: false,
};

/** Without this filter. There is no empty list of countries. */
const ALL_COUNTRIES: Country[] = COUNTRIES.map(({ key }) => key);
const areAll = (countries: readonly Country[]) => countries.length === ALL_COUNTRIES.length;

/**
 * What the user has chosen to see of a season. It is kept in the address, so
 * links and the back button work.
 *
 * The tab, the order, the countries and whether to list what was added are a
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

  /** The tabs that the user wants to see, in order. */
  readonly tabs = computed(() => {
    const { hiddenTabs } = this.preferences.saved();
    const shown = TABS.filter(({ key }) => !hiddenTabs.includes(key));
    return shown.length > 0 ? shown : TABS;
  });
  /** Off unless the user has turned them on, and then nothing else says that they exist. */
  readonly isSuggesting = computed(() => this.preferences.saved().suggestions);
  readonly sorts = computed(() => SORTS.filter(({ key }) => key !== "suggested" || this.isSuggesting()));
  private readonly isShown = (tab: Tab) => this.tabs().some(({ key }) => key === tab);

  readonly options = computed(
    (): ListOptions & Filters => {
      const { remembered, filters } = this.fromAddress();
      const wanted = { ...this.preferences.saved(), ...remembered, ...filters, query: this.query() };
      // The one that was chosen last, or linked to, may be hidden by now.
      const tab = this.isShown(wanted.tab) ? wanted.tab : this.tabs()[0].key;
      if (this.isSuggesting()) return { ...wanted, tab };
      const usual = this.preferences.saved().sort;
      const sort = [wanted.sort, usual].find((key) => key !== "suggested") ?? "popularity";
      return { ...wanted, tab, sort, queue: undefined };
    },
    // The address can change without changing what it says.
    { equal: (one, other) => JSON.stringify(one) === JSON.stringify(other) }
  );

  /**
   * Whether it is known what to show, so that nothing changes its place later.
   * An address never says which tabs are hidden.
   */
  readonly isReady = computed(() => this.preferences.state() !== "loading");

  readonly list = computed(() => arrange(this.store.shows(), this.options(), this.kept()));

  /** Shows that were dealt with, and stay until something else is listed. */
  private readonly kept = linkedSignal<unknown, ReadonlyMap<number, ListedShow>>({
    source: () => [this.options(), this.store.season()],
    computation: () => new Map(),
  });

  /** Leave a show in its place until something else is listed. */
  keep(show: ListedShow): void {
    const { id } = show.media;
    this.kept.update((kept) => (kept.has(id) ? kept : new Map([...kept, [id, show]])));
  }

  /** Whether the list is not in the order of the newest ratings, which waits for the user. */
  readonly hasNewOrder = computed(() => this.options().sort === "suggested" && this.store.hasNewRatings());

  updateOrder(): void {
    this.store.useNewRatings();
    this.kept.set(new Map());
  }

  /** Go through the suggestions, or back to the list. */
  openQueue(queue: Filters["queue"]): void {
    // Only the way there and back is a step for the back button.
    this.go(write({ queue }), queue !== undefined && this.options().queue !== undefined);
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
      const { remembered, filters } = this.fromAddress();
      const { tab, sort: order } = remembered;
      const isOff = !this.isSuggesting() && (order === "suggested" || filters.queue !== undefined);
      const isComplete = this.missing().length === 0 && (!tab || this.isShown(tab)) && !isOff;
      if (this.preferences.state() !== "known" || isComplete || this.isLeaving()) return;
      const { sort, countries, hideAdded, queue, tab: shown } = untracked(this.options);
      untracked(() => this.go(write({ tab: shown, sort, countries, hideAdded, queue }), true));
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

  /** Tabs that only have something from the hidden countries. */
  readonly foreignTabs = computed(() => {
    const { tabs, foreign } = this.list();
    return this.tabs()
      .filter(({ key }) => key !== this.options().tab && tabs[key] === 0)
      .map(({ key }) => ({ tab: key, ...productionsOf(foreign[key]) }))
      .filter(({ count }) => count > 0);
  });

  /** Other tabs where the search has found something. Only two, since the tabs have all of the counts. */
  readonly foundElsewhere = computed(() => {
    const { tabs } = this.list();
    const isSearching = this.query().trim() !== "";
    return this.tabs()
      .filter(({ key }) => isSearching && key !== this.options().tab && tabs[key] > 0)
      .slice(0, 2)
      .map(({ key, name }) => ({ key, name, count: tabs[key] }));
  });

  /**
   * What the search has found in tabs that are turned off, such as "1 short".
   * Nobody would know why it is missing otherwise. Empty without a search.
   */
  readonly foundInHiddenTabs = computed(() => {
    const { tabs, foreign } = this.list();
    if (this.query().trim() === "") return "";
    const found = TABS.filter(({ key }) => !this.isShown(key)).flatMap(({ key }) => {
      if (tabs[key] > 0) return [countOf(tabs[key], key)];
      const { count, from } = productionsOf(foreign[key]);
      return count > 0 ? [`${countOf(count, key)} from ${from}`] : [];
    });
    if (found.length === 0) return "";
    return `${together.format(found)}, in ${found.length === 1 ? "a tab" : "tabs"} that you turned off`;
  });

  /** Go to another tab, and show these countries there, which is only for now. */
  visit(tab: Tab, countries: readonly Country[]): void {
    this.preferences.change({ tab });
    this.go(write({ tab, countries: [...this.options().countries, ...countries] }));
  }

  /**
   * Choose a country, or no longer, from now on. Like with the genres, nothing
   * chosen means all of them. Others that are only shown for now stay in the
   * list, but are not remembered with it.
   */
  toggleCountry(country: Country): void {
    const toggle = (chosen: readonly Country[]): Country[] => {
      if (areAll(chosen)) return [country];
      const isChosen = chosen.includes(country);
      const changed = ALL_COUNTRIES.filter((key) => (key === country ? !isChosen : chosen.includes(key)));
      return changed.length > 0 ? changed : ALL_COUNTRIES;
    };
    const current = this.options().countries;
    const usual = this.preferences.saved().countries;
    const next = toggle(current);
    if (areAll(current) || areAll(usual) || areAll(next)) this.preferences.change({ countries: next });
    // Unless nothing would be left to remember.
    else if (usual.includes(country) !== next.includes(country) && !areAll(toggle(usual))) {
      this.preferences.change({ countries: toggle(usual) });
    }
    this.go(write({ countries: next }));
  }

  readonly active = computed((): ActiveFilter[] => {
    const { countries, genres, score, popularity, kind, view, hideAdded, earlier, withHidden, withBlocked } =
      this.options();
    const filters: (ActiveFilter | false)[] = [
      !areAll(countries) && {
        condition: "countries",
        name: countries.map((country) => nameOf(COUNTRIES, country)).join(" or "),
        clear: () => this.prefer({ countries: ALL_COUNTRIES }),
      },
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
        name: "With continuing series",
        clear: () => this.filter({ earlier: false }),
      },
      withBlocked && {
        name: "With blocked shows",
        clear: () => this.filter({ withBlocked: false }),
      },
      withHidden && {
        name: "With shows you hid",
        clear: () => this.filter({ withHidden: false }),
      },
    ];
    return filters.filter((filter) => filter !== false);
  });

  /** The same as clearing every active one, so none is left. The search has its own button. */
  clearFilters(): void {
    const change = { countries: ALL_COUNTRIES, hideAdded: false };
    this.preferences.change(change);
    this.go(write({ ...NO_FILTERS, ...change }));
  }

  /** Such as "12 movies". */
  readonly count = computed(() => countOf(this.list().shows.length, this.options().tab));

  private go(change: Params, replaceUrl = false): void {
    // An address from before 3.2 is translated once something else is chosen.
    const old = AWAY_VIEWS.find((view) => view === this.address().get("view"));
    const queryParams = old ? { view: null, [old]: "show", ...change } : change;
    void this.router.navigate([], { queryParams, queryParamsHandling: "merge", replaceUrl });
  }
}

const together = new Intl.ListFormat("en");

/** What there is from some countries, in words. */
function productionsOf(count: Record<Country, number>) {
  const listed = COUNTRIES.filter(({ key }) => count[key] > 0);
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

/** Before 3.2, what is hidden and what is blocked were views of their own. */
const AWAY_VIEWS = ["hidden", "blocked"] as const;

const QUEUES = ["all", "new"] as const;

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
      withHidden: address.get("hidden") === "show" || address.get("view") === "hidden",
      withBlocked: address.get("blocked") === "show" || address.get("view") === "blocked",
      queue: QUEUES.find((queue) => queue === address.get("suggestions")),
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
  if (change.withHidden !== undefined) params["hidden"] = change.withHidden ? "show" : null;
  if (change.withBlocked !== undefined) params["blocked"] = change.withBlocked ? "show" : null;
  if ("queue" in change) params["suggestions"] = change.queue ?? null;
  return params;
}
