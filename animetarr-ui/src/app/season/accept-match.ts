import { inject, Injectable, signal } from "@angular/core";
import type { CorrectedShow, MatchChange, MatchTarget } from "@api";
import { firstValueFrom, type Observable, Subject } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { Notices } from "../core/notices";
import { nameOf } from "./heading";
import { isDecided } from "./mismatches";
import { type ListedShow, matchLinkOf, noteOn, seriesOf } from "./show-view";

/** Long enough to notice a mistake. Later, the match can be fixed on the card. */
const UNDO_MS = 10_000;
/** How long a second click or key press can still belong to the first one. */
const DOUBLE_MS = 500;

type MatchOf<S extends MatchChange["state"]> = Extract<MatchChange, { state: S }>;

export interface ChangedMatch {
  show: CorrectedShow;
  /** It went back to what Animetarr finds by itself. */
  isUndone: boolean;
  isFromKeyboard: boolean;
}

/** What accepting the guess on a card would save. Undefined if there is nothing to accept. */
export function guessOf({ match, isReported }: ListedShow): MatchOf<"matched"> | undefined {
  // The user has said of a reported one that it is wrong.
  if (match.status !== "needs-review" || isReported) return undefined;
  const { target } = match;
  return target.kind === "movie"
    ? { state: "matched", kind: "movie", tmdbId: target.tmdbId }
    : { state: "matched", kind: "series", tvdbId: target.tvdbId, season: target.season };
}

/**
 * Confirms the guess on a card, or hides it, without the dialog. It outlives the page, since
 * the user may look at something else before the answer is there, or undo it.
 */
@Injectable({ providedIn: "root" })
export class AcceptMatch {
  private readonly api = inject(Api);
  private readonly notices = inject(Notices);

  private readonly saving = signal<ReadonlySet<number>>(new Set());
  private readonly changes = new Subject<ChangedMatch>();
  /** For the list, which may have another season by then. */
  readonly changed = this.changes.asObservable();
  private acceptedAt = -Infinity;
  private readonly settling = signal(false);
  private settlingTimer?: ReturnType<typeof setTimeout>;

  isSaving({ media }: CorrectedShow): boolean {
    return this.saving().has(media.id);
  }

  /** Whether a click may be the second of a double click on "Accept". */
  isSettling(): boolean {
    return this.settling();
  }

  /**
   * @param isFromKeyboard Then the focus has moved to the next one to accept,
   * and a second press must not accept that too.
   */
  async accept(show: ListedShow, isFromKeyboard: boolean): Promise<void> {
    const guess = guessOf(show);
    if (!guess || this.isSaving(show) || (isFromKeyboard && this.isTooSoon())) return;
    const { id } = show.media;
    const title = `“${nameOf(show)}”`;
    const accepted = await this.save(show, this.api.changeMatch(id, guess, true), `${title} was not accepted.`);
    if (!accepted) return;
    this.acceptedAt = performance.now();
    clearTimeout(this.settlingTimer);
    this.settling.set(true);
    this.settlingTimer = setTimeout(() => this.settling.set(false), DOUBLE_MS);
    this.changes.next({ show: accepted, isUndone: false, isFromKeyboard });
    // Its season may have been found at once.
    const isOpen = guess.kind === "series" && guess.season === null;
    if (!isSame(accepted.match.target, show.match.target, isOpen)) {
      this.sayDecided(accepted, title);
      return;
    }
    const link = matchLinkOf(accepted.match);
    const isLookedFor = isOpen && seriesOf(accepted.match)?.season === null;
    const season = link?.season && !isLookedFor ? `, ${link.season}` : "";
    const next = isLookedFor ? " Animetarr keeps looking for its season." : "";
    const message = `${title} is matched to “${link?.title ?? ""}”${season}.${next}`;
    if (await this.notices.offerBriefly(message, "Undo", UNDO_MS)) await this.undo(show, guess, title);
  }

  /** Leave a show out of the list. It keeps its match. */
  async hide(show: ListedShow): Promise<void> {
    if (this.isSaving(show)) return;
    const { id } = show.media;
    const title = `“${nameOf(show)}”`;
    const hidden = await this.save(show, this.api.changeMatch(id, { state: "hidden" }), `${title} was not hidden.`);
    if (!hidden) return;
    this.changes.next({ show: hidden, isUndone: false, isFromKeyboard: false });
    if (!(await this.notices.offerBriefly(`${title} is hidden now.`, "Undo", UNDO_MS))) return;
    const shown = await this.save(show, this.api.changeMatch(id, { state: "unhide" }), `${title} is still hidden.`);
    if (shown) this.changes.next({ show: shown, isUndone: true, isFromKeyboard: false });
  }

  /** Go back to what the card had: no decision, or only the series. One that was made since stays. */
  private async undo(show: ListedShow, guess: MatchOf<"matched">, title: string): Promise<void> {
    const hadSeries = isDecided(show.match);
    const back: MatchChange =
      guess.kind === "series" && hadSeries ? { ...guess, state: "undo", keepSeries: true } : { ...guess, state: "undo" };
    const change = this.api.changeMatch(show.media.id, back);
    const undone = await this.save(show, change, `The match of ${title} was not undone.`);
    if (!undone) return;
    const isUndone = hadSeries
      ? undone.match.status === show.match.status && isSame(undone.match.target, show.match.target)
      : !isDecided(undone.match);
    this.changes.next({ show: undone, isUndone, isFromKeyboard: false });
    if (!isUndone) {
      this.sayDecided(undone, title);
      return;
    }
    this.notices.info(hadSeries ? `The season of ${title} is open again.` : `${title} is back to its automatic match.`);
  }

  private sayDecided(show: CorrectedShow, title: string): void {
    const { label, link } = noteOn({ ...show, isReported: false });
    const now = `${label.toLowerCase()}${link ? ` “${link.title}”` : ""}`;
    this.notices.info(`${title} was decided in another window meanwhile, which stays: ${now}.`);
  }

  private async save(
    { media }: ListedShow,
    request: Observable<CorrectedShow>,
    failure: string
  ): Promise<CorrectedShow | undefined> {
    this.saving.update((ids) => new Set([...ids, media.id]));
    try {
      return await firstValueFrom(request);
    } catch (error) {
      const { status, message } = describeError(error);
      // With 401, the sign-in page has already opened.
      if (status !== 401) this.notices.error(`${failure} ${message}`);
      return undefined;
    } finally {
      this.saving.update((ids) => new Set([...ids].filter((id) => id !== media.id)));
    }
  }

  private isTooSoon(): boolean {
    return performance.now() - this.acceptedAt < DOUBLE_MS;
  }
}

function isSame(one: MatchTarget | null, other: MatchTarget | null, inAnySeason = false): boolean {
  if (one?.kind === "movie") return other?.kind === "movie" && one.tmdbId === other.tmdbId;
  return (
    one?.kind === "series" &&
    other?.kind === "series" &&
    one.tvdbId === other.tvdbId &&
    (inAnySeason || one.season === other.season)
  );
}
