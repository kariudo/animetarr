import { describe, expect, it, onTestFinished, vi } from "vitest";

import { openDatabase } from "./db";
import { DEFAULTS, PreferencesStore } from "./preferences";
import { KeyValueStore } from "./repositories";

function start() {
  const db = openDatabase(":memory:");
  onTestFinished(() => db.close());
  const kv = new KeyValueStore(db);
  return { db, kv, store: new PreferencesStore(kv) };
}

describe("PreferencesStore", () => {
  it("remembers them after a restart", () => {
    const { kv, store } = start();
    expect(store.get()).toEqual(DEFAULTS);
    store.change({ tab: "web" });
    store.change({ hideAdded: true });
    expect(new PreferencesStore(kv).get()).toEqual({ ...DEFAULTS, tab: "web", hideAdded: true });
  });

  it("keeps what it knows of the preferences of another version", () => {
    const { kv, store } = start();
    kv.set("preferences", { tab: "manga", sort: "title", countries: ["jp", "mars"], view: "list" });
    expect(store.get()).toEqual({ ...DEFAULTS, sort: "title" });
  });

  it("adds what an older version has not stored", () => {
    const { kv, store } = start();
    const old = { tab: "music", sort: "title", countries: ["jp", "kr"], hideAdded: true };
    kv.set("preferences", old);
    expect(store.get()).toEqual({ ...old, hiddenTabs: [], suggestions: false });
    kv.set("preferences", { ...old, hiddenTabs: ["music", "manga"] });
    expect(store.get()).toEqual({ ...old, hiddenTabs: [], suggestions: false });
  });

  it("has the defaults if they can't be read, but says so if they can't be saved", () => {
    const { db, store } = start();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    db.exec("DROP TABLE kv");
    expect(store.get()).toEqual(DEFAULTS);
    expect(warn).toHaveBeenCalledOnce();
    expect(() => store.change({ sort: "title" })).toThrow();
  });
});
