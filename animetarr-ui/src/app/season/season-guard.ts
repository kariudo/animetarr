import { inject } from "@angular/core";
import { type CanActivateFn, Router } from "@angular/router";

import { currentSeason, parseSeason, seasonPath } from "../core/season";

/** An address with a season that can't be shown leads to the current one. */
export const needsValidSeason: CanActivateFn = ({ paramMap }) => {
  const season = parseSeason(paramMap.get("year") ?? "", paramMap.get("season") ?? "");
  return season !== undefined || inject(Router).createUrlTree(seasonPath(currentSeason()));
};
