import type { ShowResult } from "@api";

export interface ListOptions {
  showMusic: boolean;
}

/**
 * The shows to display, in order. Searching, filtering and sorting belong
 * here; the page only shows the result.
 */
export function arrange(shows: readonly ShowResult[], { showMusic }: ListOptions): readonly ShowResult[] {
  return showMusic ? shows : shows.filter(({ media }) => media.category !== "music");
}
