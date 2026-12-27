import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { openDatabase } from "./db";
import { KeyValueStore } from "./repositories";
import { SupportPrompt } from "./support";

const dayOf = (day: number) => `2026-03-${String(day).padStart(2, "0")}`;

function start() {
  const db = openDatabase(":memory:");
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  const kv = new KeyValueStore(db);
  const prompt = new SupportPrompt(kv);
  const visit = (day: number) => {
    vi.setSystemTime(`${dayOf(day)}T12:00:00Z`);
    return prompt.visit(dayOf(day));
  };
  return { db, kv, prompt, visit };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

describe("SupportPrompt", () => {
  it("is due after five separate days, not five visits", () => {
    const { prompt, visit } = start();
    prompt.recordAdded();
    for (let i = 0; i < 9; i++) expect(visit(1)).toBe(false);
    for (const day of [2, 5, 9]) expect(visit(day)).toBe(false);
    expect(visit(20)).toBe(true);
  });

  it("is over once it was given out, also after a restart", () => {
    const { kv, prompt, visit } = start();
    expect(prompt.claim()).toBe(false);
    prompt.recordAdded();
    for (const day of [1, 2, 3, 4, 5]) visit(day);
    expect(prompt.claim()).toBe(true);
    const restarted = new SupportPrompt(kv);
    expect(restarted.claim()).toBe(false);
    expect(restarted.visit(dayOf(5))).toBe(false);
  });

  it("ignores days that can't be right", () => {
    const { prompt, visit } = start();
    prompt.recordAdded();
    visit(1);
    expect(prompt.visit("2036-01-01")).toBe(false);
    for (const day of [2, 3, 4]) visit(day);
    expect(visit(5)).toBe(true);
  });

  it("does not ask if it can't remember that", () => {
    const { db, prompt } = start();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    db.exec("DROP TABLE kv");
    expect(prompt.visit(dayOf(1))).toBe(false);
    expect(prompt.claim()).toBe(false);
  });
});
