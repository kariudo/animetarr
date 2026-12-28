// Decides when to ask, once, whether the user wants to support the author. The
// counting stays in this database; nothing is sent anywhere.
import { z } from "zod";

import { StorageError } from "./db";
import type { KeyValueStore } from "./repositories";

const KEY = "support-prompt";
const DAYS_OF_USE = 5;
const DAY_MS = 24 * 60 * 60_000;

const stateSchema = z.object({
  /** Separate days on which a season was viewed, up to DAYS_OF_USE. */
  days: z.int().min(0),
  /** The latest of them, such as "2026-12-27". */
  lastDay: z.string(),
  hasAdded: z.boolean(),
  /** It was shown, so never again. */
  isDone: z.boolean(),
});

type State = z.infer<typeof stateSchema>;

export class SupportPrompt {
  constructor(private readonly kv: KeyValueStore) {}

  /**
   * Count today as a day of use.
   *
   * @param day The date where the user is, which can be another one here.
   * @returns Whether it is time to ask.
   */
  visit(day: string): boolean {
    return this.tolerate(() => {
      const state = this.read();
      if (state.isDone) return false;
      if (state.days < DAYS_OF_USE && day > state.lastDay && isAboutNow(day)) {
        state.days += 1;
        state.lastDay = day;
        if (!this.kv.setIfPossible(KEY, state)) return false;
      }
      return isDue(state);
    });
  }

  /** Remember that a title was added. */
  recordAdded(): void {
    this.tolerate(() => {
      const state = this.read();
      return state.hasAdded || this.kv.setIfPossible(KEY, { ...state, hasAdded: true });
    });
  }

  /**
   * Ask to show it now. Only the first one may, whatever the user then does, so
   * that it doesn't come back in another browser.
   */
  claim(): boolean {
    return this.tolerate(() => {
      const state = this.read();
      if (!isDue(state)) return false;
      return this.kv.setIfPossible(KEY, { ...state, isDone: true });
    });
  }

  private read(): State {
    const nothing = { days: 0, lastDay: "", hasAdded: false, isDone: false };
    return this.kv.get(KEY, stateSchema) ?? nothing;
  }

  /** If it can't be remembered, don't ask. */
  private tolerate(work: () => boolean): boolean {
    try {
      return work();
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      console.warn(`Unable to count the days of use. ${error.message}`);
      return false;
    }
  }
}

const isDue = ({ days, hasAdded, isDone }: State) => !isDone && hasAdded && days >= DAYS_OF_USE;

/** With a wrong clock, a day far ahead would stop the counting. */
const isAboutNow = (day: string) => Math.abs(Date.parse(day) - Date.now()) < 2 * DAY_MS;
