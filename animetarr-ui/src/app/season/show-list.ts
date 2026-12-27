import type { ShowResult } from "@api";

/**
 * The shows to display, in order. Searching, filtering and sorting (PR 11)
 * belong here; the page only shows the result.
 */
export function arrange(shows: readonly ShowResult[]): readonly ShowResult[] {
  return shows;
}
