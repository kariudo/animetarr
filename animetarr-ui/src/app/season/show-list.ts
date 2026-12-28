import { type ListedShow, needsReview } from "./show-view";

/** The parts of a season that can be shown on their own, in this order. */
export const VIEWS = [
  { key: "review", name: "Needs review" },
  { key: "missing", name: "Not found" },
  { key: "failed", name: "Not looked up" },
  { key: "hidden", name: "Hidden" },
] as const;

export type View = (typeof VIEWS)[number]["key"];

/** The view with this name in the address, if there is one. */
export const parseView = (name: string | undefined) => VIEWS.find(({ key }) => key === name)?.key;

export interface ListOptions {
  showMusic: boolean;
  /** Undefined for everything that isn't hidden. */
  view?: View;
}

/** Which view a show belongs to. Nothing if its match is certain. */
function viewOf(show: ListedShow): View | undefined {
  if (needsReview(show)) return "review";
  switch (show.match.status) {
    case "unmatched":
    case "not-listed":
      return "missing";
    case "error":
      return "failed";
    case "hidden":
      return "hidden";
    default:
      return undefined;
  }
}

/**
 * The shows to display, in order. Searching, filtering and sorting belong
 * here; the page only shows the result.
 */
export function arrange(shows: readonly ListedShow[], { showMusic, view }: ListOptions): readonly ListedShow[] {
  return shows.filter((show) => {
    const own = viewOf(show);
    if (own === "hidden" || view === "hidden") return own === view;
    if (show.media.category === "music" && !showMusic) return false;
    return view === undefined || own === view;
  });
}
