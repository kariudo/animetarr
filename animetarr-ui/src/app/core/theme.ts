import { DestroyRef, effect, inject, Injectable, signal } from "@angular/core";

/**
 * The themes, by the name that is stored, with the background of each for the
 * bars of the browser. Also in public/theme.js, which runs before the UI is
 * loaded. Their other colors are in styles.scss and in schemes/_schemes.scss.
 */
export const THEMES = [
  { name: "light", label: "Light", color: "#f6f8f6" },
  { name: "dark", label: "Dark", color: "#0c1211" },
  { name: "catppuccin-latte", label: "Catppuccin Latte", color: "#eff1f5" },
  { name: "catppuccin-frappe", label: "Catppuccin Frappé", color: "#292c3c" },
  { name: "catppuccin-macchiato", label: "Catppuccin Macchiato", color: "#1e2030" },
  { name: "catppuccin-mocha", label: "Catppuccin Mocha", color: "#181825" },
  { name: "synthwave", label: "Synthwave", color: "#150a2b" },
] as const;

export type ThemeChoice = "system" | (typeof THEMES)[number]["name"];

const KEY = "theme";

/** The colors of the UI: light or dark like the system, unless the user chose a theme. */
@Injectable({ providedIn: "root" })
export class Theme {
  readonly choice = signal<ThemeChoice>(readChoice());

  constructor() {
    // Another tab has changed it. Without a key, everything was removed.
    const follow = ({ key }: StorageEvent) => {
      if (key === KEY || key === null) this.choice.set(readChoice());
    };
    window.addEventListener("storage", follow);
    inject(DestroyRef).onDestroy(() => window.removeEventListener("storage", follow));

    effect(() => {
      const choice = this.choice();
      const root = document.documentElement;
      if (choice === "system") delete root.dataset["theme"];
      else root.dataset["theme"] = choice;
      colorBrowser(choice);
      try {
        if (choice === "system") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, choice);
      } catch {
        // Storage is blocked, so the choice lasts until the page is closed.
      }
    });
  }
}

/**
 * The first <meta name="theme-color"> that applies counts, so that of a chosen
 * theme is before the two for the system's light and dark.
 */
function colorBrowser(choice: ThemeChoice): void {
  let meta = document.querySelector<HTMLMetaElement>("meta[name=theme-color]:not([media])");
  const color = THEMES.find(({ name }) => name === choice)?.color;
  if (!color) {
    meta?.remove();
    return;
  }
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.prepend(meta);
  }
  meta.content = color;
}

/** Anything unknown, such as a theme of a later version, means that of the system. */
function readChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY);
    return THEMES.find(({ name }) => name === stored)?.name ?? "system";
  } catch {
    return "system";
  }
}
