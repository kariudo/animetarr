import { inject, Injectable, signal } from "@angular/core";
import type { Suggestion } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { Notices } from "../core/notices";
import { nameOf } from "./heading";
import type { ListedShow } from "./show-view";

/** Long enough to notice a mistake. Later, the menu of the card can take it back. */
const UNDO_MS = 10_000;

/** "Not for me": shows that are not to be suggested. They stay in the list. */
@Injectable({ providedIn: "root" })
export class Dismissals {
  private readonly api = inject(Api);
  private readonly notices = inject(Notices);

  /** What was changed here, which holds before the server has saved it. */
  private readonly changed = signal<ReadonlyMap<number, boolean>>(new Map());
  private readonly saved = new Map<number, boolean>();
  /** One after the other, so that the last choice wins. */
  private saving = Promise.resolve();

  /** A suggestion with what was changed since it was loaded. */
  update(anilistId: number, suggestion: Suggestion): Suggestion {
    const isDismissed = this.changed().get(anilistId) ?? suggestion.isDismissed;
    return isDismissed === suggestion.isDismissed ? suggestion : { ...suggestion, isDismissed };
  }

  /** It applies at once. If it can't be saved, it is taken back. */
  set(show: ListedShow, isDismissed: boolean): void {
    const { id } = show.media;
    this.remember(id, isDismissed);
    this.saving = this.saving.then(async () => {
      try {
        await firstValueFrom(this.api.dismissSuggestion(id, isDismissed));
        this.saved.set(id, isDismissed);
      } catch (error) {
        // Unless it was changed again, which is saved next.
        if (this.changed().get(id) !== isDismissed) return;
        this.remember(id, this.saved.get(id));
        const { status, message } = describeError(error);
        // With 401, the sign-in page has already opened.
        if (status === 401) return;
        const what = isDismissed ? "is still suggested" : "is still not suggested";
        this.notices.error(`“${nameOf(show)}” ${what}. ${message}`);
      }
    });
  }

  /** The same, and offer to take it back. */
  async dismiss(show: ListedShow): Promise<void> {
    this.set(show, true);
    const message = `“${nameOf(show)}” won't be suggested any more.`;
    if (await this.notices.offerBriefly(message, "Undo", UNDO_MS)) this.set(show, false);
  }

  private remember(id: number, isDismissed: boolean | undefined): void {
    const others = [...this.changed()].filter(([other]) => other !== id);
    this.changed.set(new Map(isDismissed === undefined ? others : [...others, [id, isDismissed]]));
  }
}
