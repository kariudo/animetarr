import { Component, computed, input } from "@angular/core";

import type { ThemeChoice } from "../core/theme";

/**
 * A sample of a theme: its background with its two strongest colors. That of the
 * system is half light and half dark.
 */
@Component({
  selector: "app-theme-swatch",
  template: `
    @for (name of names(); track name) {
      <span [attr.data-theme]="name"></span>
    }
  `,
  styles: `
    :host {
      flex: none;
      display: inline-flex;
      box-sizing: border-box;
      width: 24px;
      height: 24px;
      margin-right: 12px;
      overflow: hidden;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 50%;
      // It shows these colors, also when the page may not have its own.
      forced-color-adjust: none;
    }

    span {
      flex: 1;
      background: linear-gradient(
        var(--mat-sys-surface) 50%,
        var(--mat-sys-primary) 50% 75%,
        var(--mat-sys-tertiary) 75%
      );
    }
  `,
  host: { "aria-hidden": "true" },
})
export class ThemeSwatch {
  readonly theme = input.required<ThemeChoice>();

  protected readonly names = computed(() => {
    const theme = this.theme();
    return theme === "system" ? (["light", "dark"] as const) : [theme];
  });
}
