import { Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import type { SeriesInSonarr } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError, isOutcomeUnknown } from "../core/api-error";
import { Connections } from "../core/connections";
import type { RemoveDialogData } from "./remove-series";

const UNITS = ["bytes", "KiB", "MiB", "GiB", "TiB"];

/** As Sonarr writes it, such as "12.3 GiB". */
export function sizeText(bytes: number): string {
  const power = Math.min(bytes < 1 ? 0 : Math.floor(Math.log2(bytes) / 10), UNITS.length - 1);
  return `${(bytes / 1024 ** power).toLocaleString("en", { maximumFractionDigits: 1 })} ${UNITS[power]}`;
}

/** Asks before a series is removed. Closes with what to tell the user once Sonarr doesn't have it. */
@Component({
  selector: "app-remove-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule, MatProgressBarModule],
  templateUrl: "./remove-dialog.html",
  styleUrl: "./remove-dialog.scss",
})
export class RemoveDialog {
  private readonly api = inject(Api);
  private readonly connections = inject(Connections);
  private readonly dialog = inject<MatDialogRef<RemoveDialog, string>>(MatDialogRef);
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
          if (code === "series-not-in-library") this.dialog.close("The series is not in Sonarr any more.");
          else this.loadError.set(message);
        },
      });
  }

  protected async remove(): Promise<void> {
    const series = this.series();
    if (!series || this.isRemoving()) return;
    this.isRemoving.set(true);
    this.removeError.set("");
    this.dialog.disableClose = true;
    try {
      const { message } = await firstValueFrom(this.api.removeSeries(this.data.tvdbId, this.deleteFiles()));
      this.dialog.close(message);
    } catch (error) {
      const problem = describeError(error);
      const { status, message, isFromServer } = problem;
      const isUnknown = isOutcomeUnknown(problem);
      const advice = isUnknown && !isFromServer ? " Check Sonarr before trying again." : "";
      const what = isUnknown ? "It is not known whether the series was removed." : "The series was not removed.";
      this.removeError.set(`${what} ${message}${advice}`);
      if (status === 0 || status >= 500) void this.connections.load(true);
    } finally {
      this.isRemoving.set(false);
      this.dialog.disableClose = false;
    }
  }
}
