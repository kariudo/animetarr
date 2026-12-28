import { httpResource } from "@angular/common/http";
import { Component, computed, effect, type ElementRef, inject, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { BlockEntry, BlockList } from "@api";

import { Blocking, largerOf, type LargerFranchise, moreText } from "../blocks/blocking";
import { describeError } from "../core/api-error";

/** How often to ask again while a franchise is being looked up. */
const POLL_MS = 5_000;

const isLookingUp = ({ lookup, wider }: BlockEntry) =>
  lookup.status === "looking-up" || wider.status === "looking-up";

/** The franchises that are never listed, and what is listed of them all the same. */
@Component({
  selector: "app-blocked-franchises",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatTooltipModule],
  templateUrl: "./blocked-franchises.html",
  styleUrls: ["./section.scss", "./blocked-franchises.scss"],
  host: { "(document:visibilitychange)": "refresh()" },
})
export class BlockedFranchises {
  protected readonly blocking = inject(Blocking);
  protected readonly largerOf = largerOf;
  protected readonly moreText = moreText;
  private readonly resource = httpResource<BlockList>(() => "/blocks");
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");

  protected readonly entries = computed(() =>
    this.resource.hasValue() ? this.resource.value().entries : undefined
  );
  protected readonly error = computed(() => {
    const error = this.resource.isLoading() ? undefined : this.resource.error();
    return error ? describeError(error).message : "";
  });

  constructor() {
    this.blocking.changed.pipe(takeUntilDestroyed()).subscribe(() => this.reload());
    effect((onCleanup) => {
      if (this.resource.isLoading() || !this.entries()?.some(isLookingUp)) return;
      const timer = setTimeout(() => this.refresh(), POLL_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected reload(): void {
    this.resource.reload();
  }

  /** Something may have been blocked in another tab. */
  protected refresh(): void {
    if (document.visibilityState === "visible") this.reload();
  }

  protected async remove(entry: BlockEntry): Promise<void> {
    const removing = this.blocking.remove(entry);
    // Its button goes away.
    this.heading().nativeElement.focus();
    await removing;
  }

  protected async unexcept(entry: BlockEntry, { anilistId, title }: BlockEntry["exceptions"][number]): Promise<void> {
    await this.blocking.unexcept(anilistId, title, entry);
    this.heading().nativeElement.focus();
  }

  protected async widen(entry: BlockEntry, franchise: LargerFranchise): Promise<void> {
    const widening = this.blocking.widen(entry, franchise);
    this.heading().nativeElement.focus();
    await widening;
  }

  protected async declineLarger(entry: BlockEntry): Promise<void> {
    const declining = this.blocking.declineLarger(entry);
    this.heading().nativeElement.focus();
    await declining;
  }

  protected countOf({ showCount }: BlockEntry): string {
    return showCount === 1 ? "1 show" : `${showCount} shows`;
  }

  protected formatDate(date: string): string {
    return new Date(date).toLocaleDateString(undefined, { dateStyle: "medium" });
  }
}
