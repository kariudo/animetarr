import { inject, Injectable, signal } from "@angular/core";
import type { Preferences as Saved, PreferencesChange } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "./api";
import { Notices } from "./notices";

const DEFAULTS: Saved = {
  tab: "shows",
  sort: "popularity",
  countries: ["jp"],
  hideAdded: false,
  hiddenTabs: [],
  suggestions: false,
};

/**
 * How the user likes to look at a season. The server remembers it, so that it
 * is the same on every device.
 */
@Injectable({ providedIn: "root" })
export class Preferences {
  private readonly api = inject(Api);
  private readonly notices = inject(Notices);

  /** The defaults, until the server has said otherwise. */
  readonly saved = signal(DEFAULTS);
  /** `unknown` if the server could not say it. */
  readonly state = signal<"loading" | "known" | "unknown">("loading");

  /** What was chosen before the server has said what it remembers. */
  private early: PreferencesChange = {};
  /** One after the other, so that the last choice wins. */
  private saving = Promise.resolve();
  private hasFailed = false;

  async load(): Promise<void> {
    if (this.state() === "known") return;
    this.state.set("loading");
    try {
      const saved = await firstValueFrom(this.api.preferences());
      this.saved.set({ ...saved, ...this.early });
      this.early = {};
      this.state.set("known");
    } catch {
      // The season is more important than how it is sorted.
      this.state.set("unknown");
    }
  }

  change(change: PreferencesChange): void {
    this.saved.update((saved) => ({ ...saved, ...change }));
    if (this.state() !== "known") this.early = { ...this.early, ...change };
    this.saving = this.saving.then(async () => {
      try {
        await firstValueFrom(this.api.changePreferences(change));
        this.hasFailed = false;
      } catch {
        // Once is enough. The choice itself works all the same.
        if (!this.hasFailed) this.notices.info("Your choice works here, but it could not be saved for next time.");
        this.hasFailed = true;
      }
    });
  }
}
