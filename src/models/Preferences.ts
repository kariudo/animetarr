// How the user likes to look at a season. The UI uses the types, so a new value
// has to be added there too.

/** The main categories, each with its own tab. `web` holds web series, and `extras` OVAs and specials. */
export const TABS = ["shows", "web", "movies", "shorts", "extras", "music"] as const;

export type Tab = (typeof TABS)[number];

/** `score`, `popularity` and `trending` are AniList's. `suggested` is by `ShowResult.suggestion`. */
export const SORTS = ["popularity", "trending", "score", "start", "title", "suggested"] as const;

export type Sort = (typeof SORTS)[number];

/** Where a show was produced. `other` holds Taiwan and every other country. */
export const COUNTRIES = ["jp", "cn", "kr", "other"] as const;

export type Country = (typeof COUNTRIES)[number];

export interface Preferences {
  tab: Tab;
  sort: Sort;
  /** Productions of other countries are hidden. Never empty. */
  countries: Country[];
  /** Hide what is in the library already. */
  hideAdded: boolean;
  /**
   * Tabs that the user doesn't want to see, never all of them. Not the ones to
   * show, so that a new one appears for everybody.
   */
  hiddenTabs: Tab[];
  /** Work out how well each show fits the library. Off unless the user turns it on. */
  suggestions: boolean;
}
