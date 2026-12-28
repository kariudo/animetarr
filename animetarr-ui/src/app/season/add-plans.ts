// Which seasons of a series can be added for a show.
import type { AddSeriesRequest } from "@api";

import { seasonName } from "./show-view";

export interface AddPlan {
  key: "later" | "only" | "all";
  label: string;
  request: Omit<AddSeriesRequest, "tvdbId">;
}

const ALL: AddPlan = {
  key: "all",
  label: "All seasons",
  request: { allSeasons: true, laterSeasons: true },
};

/** @param season The season that the show is. Null if it is not known. */
export function plansOf(season: number | null): AddPlan[] {
  if (season === null) return [ALL];
  if (season === 0) {
    const request = { season, confirmSpecials: true, laterSeasons: false };
    return [{ key: "only", label: "All specials of the series", request }, ALL];
  }
  const name = seasonName(season);
  return [
    { key: "later", label: `${name} and later ones`, request: { season, laterSeasons: true } },
    { key: "only", label: `Only ${name.toLowerCase()}`, request: { season, laterSeasons: false } },
    ALL,
  ];
}

/** What to add without asking. Nothing if the user has to say which season. */
export function usualPlan(season: number | null): AddPlan | undefined {
  return season === null || season === 0 ? undefined : plansOf(season)[0];
}

/** Such as "season 3" or "seasons 3, 4 and 5". */
export function nameSeasons(seasons: readonly number[]): string {
  if (seasons.length < 2) return `season ${seasons.join("")}`;
  return `seasons ${seasons.slice(0, -1).join(", ")} and ${seasons.at(-1)}`;
}
