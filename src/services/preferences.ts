// Remembers how the user likes to look at a season, so that it is the same on
// every device.
import { z } from "zod";

import { COUNTRIES, type Preferences, SORTS, TABS } from "../models";
import { StorageError } from "./db";
import type { KeyValueStore } from "./repositories";

const KEY = "preferences";

export const DEFAULTS: Preferences = {
  tab: "shows",
  sort: "popularity",
  countries: ["jp"],
  hideAdded: false,
  hiddenTabs: [],
  suggestions: false,
};

const countries = z
  .array(z.enum(COUNTRIES))
  .min(1)
  .max(COUNTRIES.length)
  // Each one once, and always in the same order.
  .transform((chosen) => COUNTRIES.filter((country) => chosen.includes(country)));

const hiddenTabs = z
  .array(z.enum(TABS))
  .max(TABS.length)
  .transform((hidden) => TABS.filter((tab) => hidden.includes(tab)))
  // Something has to be left to look at.
  .refine((hidden) => hidden.length < TABS.length);

const fields = {
  tab: z.enum(TABS),
  sort: z.enum(SORTS),
  countries,
  hideAdded: z.boolean(),
  hiddenTabs,
  suggestions: z.boolean(),
};

/** What is to be changed. Only known values, so what is stored stays small. */
export const preferencesChangeSchema = z.strictObject(fields).partial();

export type PreferencesChange = z.infer<typeof preferencesChangeSchema>;

/** A value that another version has stored must not make the others useless. */
const storedSchema = z.object({
  tab: fields.tab.catch(DEFAULTS.tab),
  sort: fields.sort.catch(DEFAULTS.sort),
  countries: fields.countries.catch(DEFAULTS.countries),
  hideAdded: fields.hideAdded.catch(DEFAULTS.hideAdded),
  hiddenTabs: fields.hiddenTabs.catch(DEFAULTS.hiddenTabs),
  suggestions: fields.suggestions.catch(DEFAULTS.suggestions),
});

export class PreferencesStore {
  constructor(private readonly kv: KeyValueStore) {}

  /** What was chosen, or the defaults if that can't be read. */
  get(): Preferences {
    try {
      return this.read();
    } catch (error) {
      if (!(error instanceof StorageError)) throw error;
      console.warn(`Using the default preferences. ${error.message}`);
      return DEFAULTS;
    }
  }

  /**
   * Change some of them. The others keep what another device may have chosen.
   *
   * @throws StorageError if it can't be remembered.
   */
  change(change: PreferencesChange): Preferences {
    const preferences = { ...this.read(), ...change };
    this.kv.set(KEY, preferences);
    return preferences;
  }

  private read(): Preferences {
    return this.kv.get(KEY, storedSchema) ?? DEFAULTS;
  }
}
