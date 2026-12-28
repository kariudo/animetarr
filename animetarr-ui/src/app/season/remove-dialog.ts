import { Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import type { SeriesInSonarr } from "@api";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { type RemoveDialogData, RemoveSeries } from "./remove-series";

const UNITS = ["bytes", "KiB", "MiB", "GiB", "TiB"];

/** As Sonarr writes it, such as "12.3 GiB". */
export function sizeText(bytes: number): string {
  const power = Math.min(bytes < 1 ? 0 : Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${(bytes / 1024 ** power).toLocaleString("en", { maximumFractionDigits: 1 })} ${UNITS[power]}`;
}

/** Asks before a series is removed. `RemoveSeries` does it, and tells the user. */
@Component({
  selector: "app-remove-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule, MatProgressBarModule],
  templateUrl: "./remove-dialog.html",
  styleUrl: "./remove-dialog.scss",
})
export class RemoveDialog {
  private readonly api = inject(Api);
  private readonly removal = inject(RemoveSeries);
  private readonly dialog = inject<MatDialogRef<RemoveDialog>>(MatDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly data = inject<RemoveDialogData>(MAT_DIALOG_DATA);

  /** Undefined until Sonarr has said it. Nothing can be removed before. */
  protected readonly series = signal<SeriesInSonarr | undefined>(undefined);
  protected readonly loadError = signal("");
  /** Never remembered, so that files are only deleted if that was chosen this time. */
  protected readonly deleteFiles = signal(false);
  protected readonly isRemoving = signal(false);
  protected readonly removeError = signal("");

  protected readonly seasons = computed(() => {
    const count = this.series()?.seasonCount;
    if (!count) return "with all of its seasons";
    return count === 1 ? "with its only season so far" : `with all of its ${count} seasons`;
  });
  /** Such as "12 files, 3.4 GiB". Empty if Sonarr doesn't say. */
  protected readonly files = computed(() => {
    const { fileCount = null, sizeOnDisk = null } = this.series() ?? {};
    const count = fileCount === null ? "" : fileCount === 1 ? "1 file" : `${fileCount.toLocaleString("en")} files`;
    return [count, sizeOnDisk ? sizeText(sizeOnDisk) : ""].filter(Boolean).join(", ");
  });

  constructor() {
    this.load();
  }

  protected load(): void {
    this.loadError.set("");
    this.api
      .seriesInSonarr(this.data.tvdbId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (series) => this.series.set(series),
        error: (error: unknown) => {
          const { code, message } = describeError(error);
          if (code !== "series-not-in-library") {
            this.loadError.set(message);
            return;
          }
          this.removal.finish(this.data.tvdbId, "The series is not in Sonarr any more.");
          this.dialog.close();
        },
      });
  }

  protected async remove(): Promise<void> {
    const series = this.series();
    if (!series || this.isRemoving()) return;
    this.isRemoving.set(true);
    this.removeError.set("");
    this.dialog.disableClose = true;
    const problem = await this.removal.remove(this.data, this.deleteFiles(), () => !this.destroyRef.destroyed);
    this.isRemoving.set(false);
    this.dialog.disableClose = false;
    if (this.destroyRef.destroyed) return;
    if (!problem) {
      this.dialog.close();
      return;
    }
    this.removeError.set(problem.message);
    if (problem.isOutcomeUnknown) {
      // It may be gone by now, so ask again before anything else can be removed.
      this.deleteFiles.set(false);
      this.series.set(undefined);
      this.load();
    }
  }
}
