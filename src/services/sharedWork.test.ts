import { expect, it, vi } from "vitest";

import { SharedWork } from "./sharedWork";

/** Work that ends when the test says so, or when it is stopped. */
function setUp() {
  const shared = new SharedWork<string>();
  const signals: AbortSignal[] = [];
  let finish: (value: string) => void = () => undefined;
  const work = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<string>((resolve, reject) => {
      finish = resolve;
      signal.addEventListener("abort", () => reject(new Error("Stopped.")));
    });
  });
  return { shared, work, signals, finish: (value: string) => finish(value) };
}

it("does the same work once at a time", async () => {
  const { shared, work, finish } = setUp();
  const both = [shared.run("a", work), shared.run("a", work)];
  finish("done");
  expect(await Promise.all(both)).toEqual(["done", "done"]);
  const again = shared.run("a", work);
  finish("again");
  expect(await again).toBe("again");
  expect(work).toHaveBeenCalledTimes(2);
});

it("only stops the work when nobody waits for it any more", async () => {
  const { shared, work, signals } = setUp();
  const [one, two] = [new AbortController(), new AbortController()];
  const first = shared.run("a", work, one.signal);
  const second = shared.run("a", work, two.signal);
  one.abort(new Error("One left."));
  await expect(first).rejects.toThrow("One left.");
  expect(signals[0].aborted).toBe(false);
  two.abort(new Error("Two left."));
  await expect(second).rejects.toThrow("Two left.");
  expect(signals[0].aborted).toBe(true);
});

it("starts again for a caller that comes after the work was stopped", async () => {
  const { shared, work, finish } = setUp();
  const abort = new AbortController();
  const first = shared.run("a", work, abort.signal);
  abort.abort();
  const second = shared.run("a", work);
  await expect(first).rejects.toThrow();
  finish("done");
  expect(await second).toBe("done");
});

it("gives a failure to everyone, and forgets it", async () => {
  const shared = new SharedWork<string>();
  const fail = () => Promise.reject(new Error("Failed."));
  const both = [shared.run("a", fail), shared.run("a", fail)];
  expect(await Promise.allSettled(both)).toMatchObject([{ status: "rejected" }, { status: "rejected" }]);
  await expect(shared.run("a", () => Promise.resolve("done"))).resolves.toBe("done");
});
