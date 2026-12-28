import { Component, computed, inject, output, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";

import { Connections } from "../core/connections";
import { LINKS } from "../core/links";

const KEY = "dataWarning";

/**
 * Tells that nothing is mounted for the data. Installs from before 3.0 don't
 * have that, and may be updated without anybody reading the log.
 */
@Component({
  selector: "app-data-warning",
  imports: [MatButtonModule, MatIconModule],
  template: `
    @if (isShown()) {
      <section class="banner warn" aria-label="Your data is not kept">
        <mat-icon svgIcon="warning" aria-hidden="true" />
        <p>
          @if (lifetime() === "process") {
            <strong>What you save is lost whenever Animetarr stops,</strong> such as corrected matches and
            passkeys, because it can't write to its data directory.
          } @else {
            <strong>What you save is lost with the next update,</strong> such as corrected matches and passkeys,
            because Animetarr's container has no volume. Mount one at <code>/data</code>.
          }
          <a target="_blank" rel="noopener" [href]="links.keepingData">How to keep your data</a>
        </p>
        <button mat-button type="button" (click)="hide()">Don't show again</button>
      </section>
    }
  `,
  styleUrls: ["./banner.scss"],
})
export class DataWarning {
  private readonly connections = inject(Connections);
  /** Nothing is said until the server has told. */
  protected readonly lifetime = computed(() => this.connections.status()?.dataLifetime ?? "lasting");
  private readonly isHidden = signal(readHidden());
  protected readonly links = LINKS;
  protected readonly isShown = computed(() => !this.isHidden() && this.lifetime() !== "lasting");

  /** The focus was on the button. */
  readonly hidden = output();

  protected hide(): void {
    this.isHidden.set(true);
    this.hidden.emit();
    try {
      // Here, since the server is about to forget it.
      localStorage.setItem(KEY, "hidden");
    } catch {
      // Storage is blocked, so it is only hidden for now.
    }
  }
}

function readHidden(): boolean {
  try {
    return localStorage.getItem(KEY) === "hidden";
  } catch {
    return false;
  }
}
