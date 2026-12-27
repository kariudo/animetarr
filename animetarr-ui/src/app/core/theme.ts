import { effect, Injectable, signal } from "@angular/core";

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "theme";

/** The light or dark theme: that of the system, unless the user chose one. */
@Injectable({ providedIn: "root" })
export class Theme {
  readonly choice = signal<ThemeChoice>(readChoice());

  constructor() {
    effect(() => {
      const choice = this.choice();
      const root = document.documentElement;
      if (choice === "system") delete root.dataset["theme"];
      else root.dataset["theme"] = choice;
      try {
        if (choice === "system") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, choice);
      } catch {
        // Storage is blocked, so the choice lasts until the page is closed.
      }
    });
  }
}

/** Also read by public/theme.js, before the UI is loaded. */
function readChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}
