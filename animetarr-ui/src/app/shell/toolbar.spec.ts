import { TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { describe, expect, it, vi } from "vitest";

import { openApp, settle, until } from "../../testing/app";
import { season, show } from "../../testing/shows";
import { Theme, THEMES } from "../core/theme";

function browserColors(): string[] {
  return [...document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")].map((meta) => meta.content);
}

async function openMenu() {
  const app = await openApp("/dashboard/2026/fall");
  (await app.requestOf("/seasons/2026/fall")).flush(season([show(1, "Frieren")]));
  await settle();
  await app.click("Main menu");
  return app;
}

describe("the toolbar", () => {
  it("links to the project and to Buy Me a Coffee", async () => {
    const app = await openMenu();
    expect(app.find("Buy me a coffee")?.getAttribute("href")).toBe("https://www.buymeacoffee.com/kariudo");
    expect(app.find("Animetarr on GitHub")?.getAttribute("href")).toBe("https://github.com/kariudo/animetarr");
  });

  it("changes the theme and remembers it", async () => {
    const app = await openMenu();
    await app.click("Theme");
    const items = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
      "true",
      ...THEMES.map(() => "false"),
    ]);
    items.find((item) => item.textContent.includes("Mocha"))?.click();
    await settle();
    expect(document.documentElement.dataset["theme"]).toBe("catppuccin-mocha");
    expect(localStorage.getItem("theme")).toBe("catppuccin-mocha");
    expect(browserColors()).toEqual(["#181825"]);
    TestBed.inject(Theme).choice.set("system");
    await settle();
    expect(document.documentElement.dataset["theme"]).toBeUndefined();
    expect(localStorage.getItem("theme")).toBeNull();
    expect(browserColors()).toEqual([]);
  });

  it("follows a theme that is chosen in another tab", async () => {
    await openMenu();
    localStorage.setItem("theme", "synthwave");
    window.dispatchEvent(new StorageEvent("storage", { key: "theme" }));
    await settle();
    expect(document.documentElement.dataset["theme"]).toBe("synthwave");
  });

  it("takes an unknown theme for that of the system", () => {
    localStorage.setItem("theme", "vaporwave");
    expect(TestBed.inject(Theme).choice()).toBe("system");
  });

  it("leads to the settings", async () => {
    const app = await openMenu();
    await app.click("Settings");
    await app.requestOf("/passkeys");
    expect(app.query("h1")?.textContent).toBe("Settings");
  });

  it("shows the version and the sources of the data", async () => {
    const app = await openMenu();
    await app.click("About Animetarr");
    (await app.requestOf("/version")).flush("3.0.0");
    await settle();
    expect(app.text()).toContain("Version 3.0.0");
    expect(app.text()).toContain("Metadata provided by TheTVDB.");
    expect(app.text()).toContain("Open Database License (ODbL)");
    expect(app.find("Licenses of bundled software, fonts and icons")?.getAttribute("href")).toBe("/licenses.txt");
  });

  it("signs out", async () => {
    const app = await openMenu();
    await app.click("Sign out");
    (await app.requestOf({ url: "/auth/session", method: "DELETE" })).flush(null);
    await until("sign-in page", () => app.query("input[name=password]") ?? undefined);
    expect(app.text()).not.toContain("Your session has ended.");
  });

  it("does not claim to be signed in when only the next page fails", async () => {
    const app = await openMenu();
    vi.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(false);
    await app.click("Sign out");
    (await app.requestOf({ url: "/auth/session", method: "DELETE" })).flush(null);
    await settle();
    expect(app.text()).not.toContain("You are still signed in.");
  });

  it("does not pretend to be signed out when that failed", async () => {
    const app = await openMenu();
    await app.click("Sign out");
    (await app.requestOf({ url: "/auth/session", method: "DELETE" })).error(new ProgressEvent("error"));
    await settle();
    expect(app.text()).toContain("You are still signed in.");
    expect(app.query("app-show-card")).not.toBeNull();
  });
});
