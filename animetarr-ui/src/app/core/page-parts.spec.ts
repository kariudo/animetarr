import { Location } from "@angular/common";
import type { HttpTestingController } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { configureApp, settle } from "../../testing/app";
import { MissingPartError, PageParts, part } from "./page-parts";

const missing = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

describe("a part of the page that can't be loaded", () => {
  let http: HttpTestingController;
  let parts: PageParts;
  /** Full page loads, which jsdom can't do. */
  let opened: string[];

  beforeEach(() => {
    http = configureApp();
    parts = TestBed.inject(PageParts);
    opened = [];
    vi.spyOn(parts, "open").mockImplementation((url) => {
      opened.push(url);
    });
  });

  const fail = async () => {
    const result = parts.load(missing);
    await settle();
    http.expectOne("/version").flush("3.0.0");
    await expect(result).resolves.toBeUndefined();
  };

  it("makes the page load again, but not over and over", async () => {
    await fail();
    expect(opened).toHaveLength(1);
    await fail();
    expect(opened).toHaveLength(1);
    expect(document.body.textContent).toContain("Reload the page to try again.");

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await fail();
    expect(opened).toHaveLength(2);
  });

  it("doesn't lose the page when the server is away", async () => {
    const result = parts.load(missing);
    await settle();
    http.expectOne("/version").error(new ProgressEvent("error"));
    await result;
    await settle();
    expect(opened).toEqual([]);
    expect(document.body.textContent).toContain("Animetarr can't be reached.");
  });

  it("doesn't reload when it can't remember that it did", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("", "SecurityError");
    });
    await fail();
    expect(opened).toEqual([]);
  });

  it("opens the page that the user was going to", async () => {
    const router = TestBed.inject(Router);
    router.resetConfig([{ path: "login", loadComponent: () => part(missing) }]);
    const going = router.navigateByUrl("/login?returnUrl=%2Fdashboard%2F2026%2Ffall");
    await settle();
    http.expectOne("/version").flush("3.0.0");
    await expect(going).resolves.toBe(false);
    await settle();
    expect(opened).toEqual(["/login?returnUrl=%2Fdashboard%2F2026%2Ffall"]);
  });

  it("keeps the address that the user was going to, for loading the page again", async () => {
    sessionStorage.setItem("reloaded-at", String(Date.now()));
    const router = TestBed.inject(Router);
    router.resetConfig([{ path: "dashboard/2023/fall", loadComponent: () => part(missing) }]);
    const going = router.navigateByUrl("/dashboard/2023/fall");
    await settle();
    http.expectOne("/version").flush("3.0.0");
    await going;
    await settle();
    expect(opened).toEqual([]);
    expect(TestBed.inject(Location).path()).toBe("/dashboard/2023/fall");
  });

  it("is told apart from other errors", async () => {
    await expect(part(missing)).rejects.toBeInstanceOf(MissingPartError);
    await expect(part(() => Promise.resolve(1))).resolves.toBe(1);
  });
});
