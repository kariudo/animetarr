import { Component, computed, inject } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";

import { Connections } from "../core/connections";
import { PageParts } from "../core/page-parts";

/** Hardly visible while all is well, and opens the details. */
@Component({
  selector: "app-connections-button",
  imports: [MatIconModule, MatTooltipModule],
  template: `
    <button
      type="button"
      [class.problem]="problem()"
      [attr.aria-label]="label()"
      [matTooltip]="label()"
      (click)="open()"
    >
      <mat-icon [svgIcon]="problem() ? 'cloud-off' : 'cloud-done'" />
      @if (problem(); as text) {
        <span>{{ text }}</span>
      }
    </button>
  `,
  styles: `
    button {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-width: 48px;
      height: 48px;
      padding: 0 12px;
      border: 0;
      border-radius: 24px;
      font: inherit;
      font-size: 0.875rem;
      font-weight: 600;
      white-space: nowrap;
      color: var(--mat-sys-on-surface-variant);
      background: none;
      cursor: pointer;
    }
    button:hover {
      background: var(--app-quiet-surface);
    }
    .problem {
      color: var(--app-warn);
    }
    @media (max-width: 899px) {
      /* The page itself has the text too. */
      span {
        display: none;
      }
    }
  `,
})
export class ConnectionsButton {
  private readonly connections = inject(Connections);
  private readonly dialog = inject(MatDialog);
  private readonly parts = inject(PageParts);

  /** In a few words, or empty. */
  protected readonly problem = computed(() => {
    const names = this.connections.problems();
    if (names.length > 0) return `Problem with ${names.join(" and ")}`;
    return this.connections.error() ? "Connections unknown" : "";
  });
  protected readonly label = computed(() => {
    if (this.problem()) return `Connections: ${this.problem()}`;
    return this.connections.status() ? "Connections: all is well" : "Connections";
  });

  protected async open(): Promise<void> {
    const part = await this.parts.load(() => import("./connections-dialog"));
    if (part) this.dialog.open(part.ConnectionsDialog, { width: "520px", autoFocus: "dialog" });
  }
}
