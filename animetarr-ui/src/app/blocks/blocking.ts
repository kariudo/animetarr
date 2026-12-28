import { inject, Injectable, signal } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import type { BlockedBy, BlockEntry, BlockPreview, ShowResult, WiderFranchise } from "@api";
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

/** The larger franchise that an entry is only a part of. */
export type LargerFranchise = NonNullable<Extract<WiderFranchise, { status: "complete" }>["franchise"]>;

export const largerOf = ({ wider }: Pick<BlockEntry, "wider">): LargerFranchise | null =>
  wider.status === "complete" ? wider.franchise : null;

export const moreText = ({ name, moreCount }: LargerFranchise): string =>
  `${name} has ${moreCount === 1 ? "1 more show" : `${moreCount} more shows`}.`;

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

/** What became of blocking a franchise. */
export interface AddedBlock {
  entry: BlockEntry;
  /** False if one that was on the list already covers it. */
  isNew: boolean;
  /** Entries for a part of it, which it has taken the place of. */
  replaced: BlockEntry[];
}

/** What the user has chosen to block. */
export interface ChosenBlock extends AddedBlock {
  /** Why each show belongs to it, as far as it is known. */
  reasons: ReadonlyMap<number, string>;
  /** Whether a larger franchise was offered. */
  hasSeenWider: boolean;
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

  /**
   * Block what a preview shows. Entries for only a part of it are replaced, and
   * their exceptions kept. The server would otherwise answer with such an entry
   * if that covers the show already, and block nothing more.
   *
   * @param part The id of an entry that is known to be a part of it.
   */
  async add(preview: BlockPreview, part?: number): Promise<AddedBlock> {
    const { anilistId, blockedBy, shows } = preview;
    const ids = new Set(shows.map((show) => show.anilistId));
    const { entries } = await firstValueFrom(this.api.blocks());
    let parts = entries.filter(
      ({ id, showCount, exceptions }) =>
        id === part || (id !== anilistId && ids.has(id) && showCount + exceptions.length < shows.length)
    );
    // Something else covers it, so there is nothing to replace.
    if (blockedBy && !parts.some(({ id }) => id === blockedBy.id)) parts = [];
    const [first, ...others] = parts;
    let added = await firstValueFrom(this.api.addBlock({ anilistId, ...(first ? { replaces: first.id } : {}) }));
    let { isNew } = added;
    for (const { id } of others) {
      added = await firstValueFrom(this.api.addBlock({ anilistId, replaces: id }));
      isNew ||= added.isNew;
    }
    return { entry: added.entry, isNew, replaced: parts };
  }

  private async apply({ entry, isNew, replaced, reasons, hasSeenWider }: ChosenBlock, show: string): Promise<void> {
    const { id, name } = entry;
    this.changes.next(({ media }, before) => {
      if (before) return replaced.some((part) => part.id === before.id) ? { ...before, id, name } : before;
      const reason = reasons.get(media.id);
      return reason === undefined ? null : { id, name, reason };
    });
    let isUndoOpen = isNew;
    void this.follow(entry, () => isUndoOpen && !hasSeenWider, (latest, franchise) => {
      // Takes the place of the notice below.
      void this.offerLarger(latest, franchise);
    });
    if (!isNew) {
      this.notices.info(`“${show}” is blocked with “${name}”, which was on the list already.`);
      return;
    }
    await this.offerUndo(entry, replaced);
    isUndoOpen = false;
  }

  /** Only for a new entry: one that was there before must not go. */
  private async offerUndo(entry: BlockEntry, replaced: readonly BlockEntry[]): Promise<void> {
    const message = `“${entry.name}” is blocked.`;
    const [part, ...others] = replaced;
    // Their exceptions are mixed now, so they can't be told apart again.
    if (others.length > 0) this.notices.info(`${message} It takes the place of ${replaced.length} entries.`);
    else if (!(await this.notices.offerBriefly(message, "Undo", UNDO_MS))) return;
    else if (part) await this.bringBack(part, entry);
    else await this.remove(entry, false);
  }

  /** Block only the part again that was blocked before. */
  private async bringBack(part: BlockEntry, whole: BlockEntry): Promise<void> {
    const isBack = await this.save(whole, `“${whole.name}” is still blocked.`, async () => {
      const name = part.hasOwnName ? { name: part.name } : {};
      const { entry } = await firstValueFrom(this.api.addBlock({ anilistId: part.id, replaces: whole.id, ...name }));
      // The server never keeps one for the show that the entry starts from.
      const missing = part.exceptions.filter((one) => !entry.exceptions.some((kept) => kept.anilistId === one.anilistId));
      for (const { anilistId } of missing) await firstValueFrom(this.api.addBlockException(entry.id, anilistId));
      // There is a larger one, so none was offered because the user had declined it.
      if (part.wider.status === "complete" && !part.wider.franchise) {
        await firstValueFrom(this.api.declineWiderBlock(entry.id));
      }
      return true;
    });
    if (!isBack) return;
    // Which shows are listed again is for the server to say.
    this.reload();
    this.notices.info(`Only “${part.name}” is blocked again.`);
  }

  private async offerLarger(entry: BlockEntry, franchise: LargerFranchise): Promise<void> {
    const message = `“${entry.name}” is blocked. ${moreText(franchise)}`;
    if (await this.notices.offerBriefly(message, "Block all", UNDO_MS)) await this.widen(entry, franchise);
  }

  /** Block the larger franchise instead of the part of it that is blocked now. */
  async widen(part: BlockEntry, franchise: LargerFranchise): Promise<void> {
    const done = await this.save(part, `“${franchise.name}” is not blocked.`, async () =>
      this.add(await firstValueFrom(this.api.blockPreview(franchise.anilistId)), part.id)
    );
    if (!done) return;
    const { entry, isNew, replaced } = done;
    const { id, name } = entry;
    this.changes.next((_, before) =>
      before && replaced.some((one) => one.id === before.id) ? { ...before, id, name } : before
    );
    void this.follow(entry);
    if (isNew) await this.offerUndo(entry, replaced);
    else this.notices.info(`“${franchise.name}” is blocked with “${name}”, which was on the list already.`);
  }

  /** Don't offer the larger franchise any more. */
  async declineLarger(entry: BlockEntry): Promise<void> {
    const failure = "Your answer was not saved.";
    if (await this.save(entry, failure, () => firstValueFrom(this.api.declineWiderBlock(entry.id)))) this.reload();
  }

  /** @param canUndo Offer to block it again. */
  async remove(by: Pick<BlockEntry, "id" | "name">, canUndo = true): Promise<void> {
    const { id, name } = by;
    const removed = await this.save(by, `“${name}” is still blocked.`, async () => {
      // The entry is gone afterwards, and its exceptions with it.
      const { entries } = await firstValueFrom(this.api.blocks());
      const entry = entries.find((one) => one.id === id);
      if (entry) await firstValueFrom(this.api.removeBlock(id));
      return { exceptions: entry?.exceptions ?? [], ownName: entry?.hasOwnName ? entry.name : undefined };
    });
    if (!removed) return;
    this.changes.next((_, before) => (before?.id === id ? null : before));
    const message = `“${name}” is no longer blocked.`;
    if (!canUndo) this.notices.info(message);
    else if (await this.notices.offerBriefly(message, "Undo", UNDO_MS)) await this.restore({ id, name }, removed);
  }

  private async restore(
    { id, name }: Pick<BlockEntry, "id" | "name">,
    { exceptions, ownName }: { exceptions: BlockEntry["exceptions"]; ownName: string | undefined }
  ): Promise<void> {
    const restored = await this.save({ id, name }, `“${name}” is not blocked again.`, async () => {
      const { entry } = await firstValueFrom(this.api.addBlock({ anilistId: id, ...(ownName === undefined ? {} : { name: ownName }) }));
      for (const { anilistId } of exceptions) await firstValueFrom(this.api.addBlockException(entry.id, anilistId));
      return entry;
    }, false);
    // Which shows it covers is for the server to say.
    this.reload();
    if (!restored) return;
    void this.follow(restored);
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

  /**
   * Load the shows again once the franchise is known completely.
   *
   * @param isAsking Whether it is still of use to know the larger franchise.
   */
  private async follow(
    { id, lookup }: Pick<BlockEntry, "id" | "lookup">,
    isAsking = () => false,
    onLarger: (entry: BlockEntry, franchise: LargerFranchise) => void = () => undefined
  ): Promise<void> {
    let isIncomplete = lookup.status === "looking-up";
    const end = performance.now() + POLL_LIMIT_MS;
    while ((isIncomplete || isAsking()) && performance.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        const { entries } = await firstValueFrom(this.api.blocks());
        const entry = entries.find((one) => one.id === id);
        if (!entry) return;
        if (isIncomplete && entry.lookup.status !== "looking-up") {
          isIncomplete = false;
          this.reload();
        }
        if (!isAsking() || entry.wider.status === "looking-up") continue;
        const larger = largerOf(entry);
        if (larger) onLarger(entry, larger);
        isAsking = () => false;
      } catch {
        // The season is up to date again when it is loaded the next time.
        return;
      }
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
