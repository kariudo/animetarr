import { Component, computed, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";

import { LINKS } from "../core/links";
import { Support } from "./support";

/** A small card in the corner. It takes neither the focus nor any clicks. */
@Component({
  selector: "app-support-prompt",
  imports: [MatButtonModule, MatIconModule],
  template: `
    @if (isVisible()) {
      <aside aria-labelledby="support-title">
        <button
          class="close"
          mat-icon-button
          type="button"
          aria-label="Close and don't ask again"
          (click)="support.close()"
        >
          <mat-icon svgIcon="close" />
        </button>
        <h2 id="support-title">Enjoying Animetarr?</h2>
        <p>
          It is free and made in spare time. If it is useful to you, consider buying its author a
          coffee. This is the only time you will be asked.
        </p>
        <div class="actions">
          <a
            mat-flat-button
            target="_blank"
            rel="noopener"
            [href]="link"
            (click)="support.close()"
            ><mat-icon svgIcon="coffee" />Support</a
          >
          <button mat-button type="button" (click)="support.close()">No thanks</button>
        </div>
      </aside>
    }
  `,
  styles: `
    aside {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 20;
      box-sizing: border-box;
      width: min(360px, calc(100vw - 32px));
      padding: 20px;
      border: 1px solid var(--app-line);
      border-radius: 20px;
      background: var(--mat-sys-surface-container-high);
      box-shadow: var(--app-shadow);
    }
    @media (max-width: 599px) {
      aside {
        right: 16px;
        bottom: 16px;
      }
    }
    .close {
      float: right;
      margin: -12px -12px 0 0;
    }
    h2 {
      margin: 0 0 6px;
      font-size: 1.0625rem;
      font-weight: 600;
    }
    p {
      margin: 0 0 16px;
      font-size: 0.875rem;
      color: var(--mat-sys-on-surface-variant);
    }
    .actions {
      display: flex;
      gap: 8px;
    }
  `,
})
export class SupportPrompt {
  protected readonly support = inject(Support);
  protected readonly link = LINKS.coffee;
  protected readonly isVisible = computed(() => this.support.isOpen() && !this.support.isBusy());
}
