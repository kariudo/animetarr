import { Component, computed, DestroyRef, type ElementRef, inject, signal, viewChild } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import type { BlockPreview, CoveredShow } from "@api";
import { EMPTY, repeat, type Subscription, timer } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { seasonLabel } from "../core/season";
import { type BlockDialogData, Blocking, type ChosenBlock } from "./blocking";

/** The server waits a while itself, so this is only for when it answers at once. */
const PAUSE_MS = 1_000;

const showsOf = (count: number) => (count === 1 ? "1 show" : `${count} shows`);

const FORMATS: Record<string, string> = {
  TV: "TV",
  TV_SHORT: "Short",
  MOVIE: "Movie",
  SPECIAL: "Special",
  OVA: "OVA",
  ONA: "Web series",
  MUSIC: "Music",
};

/** Shows what a franchise has before it is blocked. Closes with what was blocked. */
@Component({
  selector: "app-block-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule, MatProgressBarModule],
  templateUrl: "./block-dialog.html",
  styleUrl: "./block-dialog.scss",
})
export class BlockDialog {
  private readonly api = inject(Api);
  private readonly blocking = inject(Blocking);
  private readonly dialog = inject<MatDialogRef<BlockDialog, ChosenBlock>>(MatDialogRef);
  protected readonly data = inject<BlockDialogData>(MAT_DIALOG_DATA);

  protected readonly showsOf = showsOf;
  protected readonly season = seasonLabel(this.data.season);

  /** By the show that each starts from. */
  private readonly previews = signal<ReadonlyMap<number, BlockPreview>>(new Map());
  /** The show that the user has pressed, which may only be a part of the franchise. */
  private readonly own = computed(() => this.previews().get(this.data.anilistId));
  protected readonly wider = computed(() => {
    const wider = this.own()?.wider;
    return wider?.status === "complete" ? wider.franchise : null;
  });
  protected readonly isWiderPending = computed(() => {
    const own = this.own();
    return own?.lookup.status === "complete" && own.wider.status === "looking-up";
  });
  protected readonly hasWiderFailed = computed(() => this.own()?.wider.status === "error");
  protected readonly isWide = signal(false);
  private readonly subject = computed(() => (this.isWide() && this.wider()?.anilistId) || this.data.anilistId);
  protected readonly preview = computed(() => this.previews().get(this.subject()));
  protected readonly ownCount = computed(() => this.own()?.shows.length ?? 0);
  protected readonly ownName = computed(() => this.own()?.name ?? this.data.name);

  /** What the user would block. The preview of the larger franchise is called after the show that it starts from. */
  protected readonly name = computed(() => (this.isWide() && this.wider()?.name) || this.ownName());

  /** Whether what blocks it already is only a part of it. */
  protected readonly isPartBlocked = computed(() => {
    const preview = this.preview();
    const by = preview?.blockedBy?.id;
    return this.isWide() && by !== preview?.anilistId && preview?.shows.some((show) => show.anilistId === by);
  });

  protected readonly isIncomplete = computed(() => this.preview()?.lookup.status === "looking-up");
  protected readonly lookupError = computed(() => {
    const lookup = this.preview()?.lookup;
    if (lookup?.status === "error") return lookup.message;
    return lookup?.status === "complete" ? (lookup.refreshError ?? "") : "";
  });
  /** Those that would leave the season on the screen. */
  protected readonly inSeason = computed(() => (this.preview()?.inSeason?.shows ?? []).filter((show) => !show.isException));
  protected readonly inLibrary = computed(() => {
    const of = (service: "Sonarr" | "Radarr") =>
      this.inSeason().filter(({ anilistId }) => this.data.library.get(anilistId) === service);
    return (["Sonarr", "Radarr"] as const).flatMap((service) => {
      const shows = of(service);
      if (shows.length === 0) return [];
      return [shows.length === 1 ? `${service} has “${shows[0].title}”, and keeps it.` : `${service} has ${shows.length} of these, and keeps them.`];
    });
  });

  /** For a screen reader, when there is news. */
  protected readonly announcement = computed(() => {
    const preview = this.preview();
    if (!preview || this.isIncomplete()) return "";
    const wider = this.wider();
    let more = "";
    if (this.isWiderPending()) more = " It may be only a part of its franchise.";
    else if (wider && !this.isWide()) more = ` It is part of ${wider.name}, with ${showsOf(wider.showCount)}.`;
    return `${this.name()} has ${showsOf(preview.shows.length)}, ${this.inSeason().length} of them in ${this.season}.${more}`;
  });

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");
  private loading?: Subscription;
  protected readonly loadError = signal("");
  protected readonly isSaving = signal(false);
  protected readonly saveError = signal("");

  constructor() {
    // Closing the dialog ends the request, and with it the search on the server.
    inject(DestroyRef).onDestroy(() => this.loading?.unsubscribe());
    this.load();
  }

  protected choose(isWide: boolean): void {
    this.isWide.set(isWide);
    this.load();
  }

  protected retry(): void {
    // Its button goes away.
    this.heading().nativeElement.focus();
    this.load();
  }

  /** Ask again for as long as the server is still looking. */
  private load(): void {
    this.loading?.unsubscribe();
    const id = this.subject();
    this.loadError.set("");
    if (this.isKnown(id)) return;
    this.loading = this.api
      .blockPreview(id, this.data.season)
      .pipe(repeat({ delay: () => (this.isKnown(id) ? EMPTY : timer(PAUSE_MS)) }))
      .subscribe({
        next: (preview) => this.previews.update((all) => new Map([...all, [id, preview]])),
        error: (error: unknown) => this.loadError.set(describeError(error).message),
      });
  }

  private isKnown(id: number): boolean {
    const preview = this.previews().get(id);
    if (!preview || preview.lookup.status !== "complete") return false;
    return id !== this.data.anilistId || preview.wider.status !== "looking-up";
  }

  protected formatOf({ format }: CoveredShow): string {
    return format ? (FORMATS[format] ?? format) : "";
  }

  protected async block(): Promise<void> {
    const preview = this.preview();
    if (!preview || this.isSaving()) return;
    this.isSaving.set(true);
    this.saveError.set("");
    this.dialog.disableClose = true;
    try {
      const added = await this.blocking.add(preview);
      const covered = [...preview.shows, ...(preview.inSeason?.shows ?? [])];
      const reasons = new Map(
        covered.flatMap(({ anilistId, reason }) =>
          added.entry.exceptions.some((one) => one.anilistId === anilistId) ? [] : [[anilistId, reason] as const]
        )
      );
      this.dialog.close({ ...added, reasons, hasSeenWider: this.wider() !== null });
    } catch (error) {
      this.saveError.set(describeError(error).message);
    } finally {
      this.isSaving.set(false);
      this.dialog.disableClose = false;
    }
  }
}
