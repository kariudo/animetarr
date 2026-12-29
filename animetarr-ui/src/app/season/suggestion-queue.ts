import { computed, inject, Injectable, linkedSignal } from "@angular/core";

import { Connections } from "../core/connections";
import type { Season } from "../core/season";
import { AddShow } from "./add-show";
import { Browse } from "./browse";
import { Dismissals } from "./dismissals";
import { SeasonStore } from "./season-store";
import { bySuggestion, countryOf, tabOf } from "./show-list";
import { fitOf, type ListedShow, unsupportedReason } from "./show-view";

interface Situation {
  season?: Season;
  seen: readonly number[];
  shows: readonly ListedShow[];
  open: readonly ListedShow[];
}

/**
 * The suggestions of a season, to go through one by one. It has those of every
 * tab, and leaves out what the user never wants to see. Nothing but the user
 * moves it on, not even adding a show.
 *
 * Provided by the page, so that it goes on where it was after a look at the list.
 */
@Injectable()
export class SuggestionQueue {
  private readonly store = inject(SeasonStore);
  private readonly browse = inject(Browse);
  private readonly addShow = inject(AddShow);
  private readonly connections = inject(Connections);
  private readonly dismissals = inject(Dismissals);

  /** What still has to be decided, the best first. Also what was skipped. */
  private readonly open = computed(() =>
    this.store
      .shows()
      .filter((show) => fitOf(show) !== undefined && this.isWanted(show) && this.canBeAdded(show))
      .sort(bySuggestion)
  );
  /** The shows that the user is done with for now, in the order in which that was. */
  private readonly seen = linkedSignal<Season | undefined, readonly number[]>({
    source: this.store.season,
    computation: () => [],
  });
  /** It stays until the user goes on, also if it was added or newer ratings have come. */
  private readonly currentId = linkedSignal<Situation, number | undefined>({
    source: () => ({
      season: this.store.season(),
      seen: this.seen(),
      shows: this.store.shows(),
      open: this.open(),
    }),
    computation: ({ season, seen, shows, open }, previous) => {
      const id = previous?.source.season === season ? previous?.value : undefined;
      const before = seen.includes(id ?? 0) ? undefined : shows.find(({ media }) => media.id === id);
      if (before && this.isWanted(before) && !before.suggestion?.isDismissed) return id;
      return open.find(({ media }) => !seen.includes(media.id))?.media.id;
    },
  });

  readonly current = computed(() => this.store.shows().find(({ media }) => media.id === this.currentId()));
  /** Whether it needs no decision any more, since the library gets it. */
  readonly isAdded = computed(() => {
    const current = this.current();
    const state = current && this.addShow.stateOf(current);
    return state === "adding" || state === "in-library";
  });
  private readonly left = computed(() => {
    const seen = new Set(this.seen());
    return this.open().filter(({ media }) => !seen.has(media.id) && media.id !== this.currentId()).length;
  });
  readonly position = computed(() => this.seen().length + 1);
  readonly total = computed(() => this.seen().length + this.left() + (this.current() ? 1 : 0));
  /** How many of those that were gone through could still be added. */
  readonly skipped = computed(() => this.open().filter(({ media }) => this.seen().includes(media.id)).length);
  readonly hasStarted = computed(() => this.seen().length > 0);

  /** What the list says to get here. Empty if there is no reason to. */
  readonly entrance = computed(() => {
    if (!this.browse.isSuggesting()) return "";
    const count = this.open().length;
    if (count > 0) return count === 1 ? "Look at 1 suggestion" : `Go through ${count} suggestions`;
    switch (this.store.suggestions()?.status) {
      case "preparing":
        return "Suggestions are being prepared";
      case "not-enough":
      case "unavailable":
        return "Why there are no suggestions";
      default:
        return "";
    }
  });

  /** Go on without deciding. */
  skip(): void {
    const id = this.currentId();
    if (id !== undefined) this.seen.update((seen) => [...seen, id]);
  }

  /** Never suggest it again, and go on. */
  dismiss(): void {
    const current = this.current();
    if (!current) return;
    this.skip();
    this.dismissals.set(current, true);
  }

  /** Go back to the last one, and suggest it again if it was dismissed. */
  goBack(): void {
    const id = this.seen().at(-1);
    if (id === undefined) return;
    const last = this.store.shows().find(({ media }) => media.id === id);
    this.seen.update((seen) => seen.slice(0, -1));
    if (!last) return;
    if (last.suggestion?.isDismissed) this.dismissals.set(last, false);
    this.currentId.set(id);
  }

  /** Go through those that were skipped. */
  startAgain(): void {
    this.seen.set([]);
  }

  /** As far as the user has said what to see, apart from what is only filtered for now, and what a library could have. */
  private isWanted(show: ListedShow): boolean {
    const { media, match, blockedBy } = show;
    const { countries, queue } = this.browse.options();
    return (
      !blockedBy &&
      !unsupportedReason(show, this.connections.isRadarrMissing()) &&
      match.status !== "hidden" &&
      this.browse.tabs().some(({ key }) => key === tabOf(media)) &&
      countries.includes(countryOf(media)) &&
      (queue !== "new" || media.continuity === "new")
    );
  }

  /** Also if it first needs a match. */
  private canBeAdded(show: ListedShow): boolean {
    // Sonarr gets it by itself.
    if (this.addShow.libraryOf(show).librarySeason === "awaited") return false;
    const state = this.addShow.stateOf(show);
    return state === "possible" || (state === "impossible" && !show.match.target);
  }
}
