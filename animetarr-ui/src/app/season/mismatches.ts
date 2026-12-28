import { Injectable, signal } from "@angular/core";
import type { Media, ShowMatch } from "@api";

/** Where the UI from before 3.0 kept the titles that were marked as wrong. */
const KEY = "mismatches";

/**
 * The shows that the user had marked as mismatched before matches could be
 * corrected. They need to be reviewed, and are forgotten once that is done.
 */
@Injectable({ providedIn: "root" })
export class Mismatches {
  private readonly titles = signal<ReadonlySet<string>>(readTitles());

  has({ title }: Pick<Media, "title">): boolean {
    const titles = this.titles();
    // It was called by the first of these that it had, which may be another now.
    return titles.size > 0 && titlesOf(title).some((name) => titles.has(name));
  }

  /** The user has decided what these are. */
  forget(shows: readonly { media: Pick<Media, "title"> }[]): void {
    const decided = new Set(shows.flatMap(({ media }) => titlesOf(media.title)));
    const left = [...this.titles()].filter((title) => !decided.has(title));
    if (left.length === this.titles().size) return;
    this.titles.set(new Set(left));
    try {
      if (left.length > 0) localStorage.setItem(KEY, JSON.stringify(left));
      else localStorage.removeItem(KEY);
    } catch {
      // Storage is blocked or full. The decision itself is on the server.
    }
  }
}

/** Whether the user has decided what a show is, or that it should be hidden. */
export function isDecided(match: ShowMatch): boolean {
  return match.status !== "error" && match.method === "override";
}

function titlesOf({ english, romaji, native }: Media["title"]): string[] {
  return [english, romaji, native].filter((title) => title !== null);
}

function readTitles(): Set<string> {
  try {
    const titles: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(titles) ? titles.filter((title) => typeof title === "string") : []);
  } catch {
    return new Set();
  }
}
