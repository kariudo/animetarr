import { inject, Injectable, signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import type { BlockedBy, BlockEntry, ShowResult } from "@api";
import { firstValueFrom, Subject } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { Notices } from "../core/notices";
import { PageParts } from "../core/page-parts";
import type { Season } from "../core/season";

/** Long enough to notice a mistake. Later, the settings have it too. */
const UNDO_MS = 10_000;
/** How often to ask whether a franchise is known completely, and for how long. */
const POLL_MS = 3_000;
const POLL_LIMIT_MS = 10 * 60_000;

/** What blocks a show now, by what blocked it before. */
export type BlockChange = (show: Pick<ShowResult, "media">, before: BlockedBy | null) => BlockedBy | null;

export interface BlockDialogData {
  anilistId: number;
  /** What the show is called on its card. */
  name: string;
  season: Season;
  /** Which shows of the season Sonarr or Radarr has. */
  library: ReadonlyMap<number, "Sonarr" | "Radarr">;
}

/** What the user has chosen to block. */
export interface ChosenBlock {
  entry: BlockEntry;
  isNew: boolean;
  /** Why each show belongs to it, as far as it is known. */
  reasons: ReadonlyMap<number, string>;
}

/**
 * Blocks franchises, and takes that back. It outlives the page, since the user
 * may look at something else before a franchise is known completely, or undo it.
 */
@Injectable({ providedIn: "root" })
export class Blocking {
  private readonly api = inject(Api);
  private readonly dialog = inject(MatDialog);
  private readonly notices = inject(Notices);
  private readonly parts = inject(PageParts);

  private readonly changes = new Subject<BlockChange>();
  /** For lists of shows. The server knows of the change by then. */
  readonly changed = this.changes.asObservable();
  /** The entries that are being changed, by id. */
  private readonly saving = signal<ReadonlySet<number>>(new Set());

  isSaving(id: number): boolean {
    return this.saving().has(id);
  }

  /** Ask what of its franchise to block. */
  async open(data: BlockDialogData): Promise<void> {
    const part = await this.parts.load(() => import("./block-dialog"));
    // Something else, such as this for another show, was opened meanwhile.
    if (!part || this.dialog.openDialogs.length > 0) return;
    const dialog = this.dialog.open<unknown, BlockDialogData, ChosenBlock>(part.BlockDialog, {
      data,
      width: "560px",
      maxWidth: "calc(100vw - 16px)",
      autoFocus: "dialog",
    });
    const chosen = await firstValueFrom(dialog.afterClosed());
    if (chosen) await this.apply(chosen, data.name);
  }

  private async apply({ entry, isNew, reasons }: ChosenBlock, show: string): Promise<void> {
    const { id, name } = entry;
    this.changes.next(({ media }, before) => {
      const reason = reasons.get(media.id);
      return before ?? (reason === undefined ? null : { id, name, reason });
    });
    if (entry.lookup.status === "looking-up") void this.reloadOnceComplete(id);
    if (!isNew) {
      this.notices.info(`“${show}” is blocked with “${name}”, which was on the list already.`);
      return;
    }
    if (await this.notices.offerBriefly(`“${name}” is blocked.`, "Undo", UNDO_MS)) await this.remove(entry, false);
  }

  /** @param canUndo Offer to block it again. */
  async remove(by: Pick<BlockEntry, "id" | "name">, canUndo = true): Promise<void> {
    const { id, name } = by;
    const removed = await this.save(by, `“${name}” is still blocked.`, async () => {
      // The entry is gone afterwards, and its exceptions with it.
      const { entries } = await firstValueFrom(this.api.blocks());
      const entry = entries.find((one) => one.id === id);
      if (entry) await firstValueFrom(this.api.removeBlock(id));
      return { exceptions: entry?.exceptions ?? [] };
    });
    if (!removed) return;
    this.changes.next((_, before) => (before?.id === id ? null : before));
    const message = `“${name}” is no longer blocked.`;
    if (!canUndo) this.notices.info(message);
    else if (await this.notices.offerBriefly(message, "Undo", UNDO_MS)) await this.restore(id, name, removed.exceptions);
  }

  private async restore(id: number, name: string, exceptions: BlockEntry["exceptions"]): Promise<void> {
    const restored = await this.save({ id, name }, `“${name}” is not blocked again.`, async () => {
      const { entry } = await firstValueFrom(this.api.addBlock({ anilistId: id, name }));
      for (const { anilistId } of exceptions) await firstValueFrom(this.api.addBlockException(entry.id, anilistId));
      return entry;
    }, false);
    // Which shows it covers is for the server to say.
    this.reload();
    if (!restored) return;
    if (restored.lookup.status === "looking-up") void this.reloadOnceComplete(restored.id);
    this.notices.info(`“${name}” is blocked again.`);
  }

  /** List one show of a franchise all the same. */
  async except(anilistId: number, title: string, by: BlockedBy): Promise<void> {
    const done = await this.save(by, `“${title}” is still blocked.`, () =>
      firstValueFrom(this.api.addBlockException(by.id, anilistId))
    );
    if (!done) return;
    this.changes.next(({ media }, before) => (media.id === anilistId ? null : before));
    if (!(await this.notices.offerBriefly(`“${title}” is listed again.`, "Undo", UNDO_MS))) return;
    await this.unexcept(anilistId, title, by);
  }

  /** Block a show with its franchise after all. */
  async unexcept(anilistId: number, title: string, by: Pick<BlockedBy, "id" | "name"> & Partial<BlockedBy>): Promise<void> {
    const done = await this.save(by, `“${title}” is still listed.`, () =>
      firstValueFrom(this.api.removeBlockException(by.id, anilistId))
    );
    if (!done) return;
    const { id, name, reason = "" } = by;
    this.changes.next(({ media }, before) => (media.id === anilistId ? { id, name, reason } : before));
    this.notices.info(`“${title}” is blocked with “${name}” again.`);
  }

  /** Nothing is known to have changed, but the server may know more. */
  private reload(): void {
    this.changes.next((_, before) => before);
  }

  private async reloadOnceComplete(id: number): Promise<void> {
    const end = performance.now() + POLL_LIMIT_MS;
    while (performance.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        const { entries } = await firstValueFrom(this.api.blocks());
        const entry = entries.find((one) => one.id === id);
        if (!entry) return;
        if (entry.lookup.status === "looking-up") continue;
      } catch {
        // The season is up to date again when it is loaded the next time.
        return;
      }
      this.reload();
      return;
    }
  }

  /**
   * @param isListed Whether the entry should be on the list already.
   * @returns Undefined if it failed, which the user has been told.
   */
  private async save<T>(
    { id, name }: Pick<BlockEntry, "id" | "name">,
    failure: string,
    work: () => Promise<T>,
    isListed = true
  ): Promise<T | undefined> {
    if (this.isSaving(id)) return undefined;
    this.saving.update((ids) => new Set([...ids, id]));
    try {
      return await work();
    } catch (error) {
      const { status, message } = describeError(error);
      // With 401, the sign-in page has already opened.
      if (status === 404 && isListed) {
        // It was removed somewhere else, so what is on the screen is old.
        this.notices.info(`“${name}” is not on the block list any more.`);
        this.reload();
      } else if (status !== 401) this.notices.error(`${failure} ${message}`);
      return undefined;
    } finally {
      this.saving.update((ids) => new Set([...ids].filter((one) => one !== id)));
    }
  }
}
