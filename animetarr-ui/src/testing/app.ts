import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from "@angular/common/http/testing";
import { provideAppInitializer } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MATERIAL_ANIMATIONS } from "@angular/material/core";
import { RouterTestingHarness } from "@angular/router/testing";
import type { Preferences } from "@api";

import { provideAppRouter } from "../app/app.routes";
import { apiInterceptor } from "../app/core/api-interceptor";
import { registerIcons } from "../app/core/icons";
// Loaded on demand by the app, but here at once so that tests need not wait.
import "../app/blocks/block-dialog";
import "../app/login/login";
import "../app/season/details-dialog";
import "../app/season/match-dialog";
import "../app/season/remove-dialog";
import "../app/season/trailer-dialog";
import "../app/season/season-page";
import "../app/settings/settings-page";
import "../app/shell/about";
import "../app/shell/connections-dialog";

export function configureApp(): HttpTestingController {
  TestBed.configureTestingModule({
    providers: [
      provideAppRouter(),
      provideHttpClient(withInterceptors([apiInterceptor])),
      provideHttpClientTesting(),
      provideAppInitializer(registerIcons),
      { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
    ],
  });
  return TestBed.inject(HttpTestingController);
}

/** Let promises and lazy imports finish, and update the page. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
  }
}

/**
 * Wait until something is there. A part that is loaded on demand can take any
 * time, so nothing in it may be expected after a fixed number of steps.
 */
export async function until<T>(what: string, find: () => T | undefined): Promise<T> {
  const deadline = performance.now() + 4000;
  for (;;) {
    await settle();
    const found = find();
    if (found !== undefined) return found;
    if (performance.now() > deadline) throw new Error(`There is no ${what}.`);
  }
}

export const PREFERENCES: Preferences = {
  tab: "shows",
  sort: "popularity",
  countries: ["jp"],
  hideAdded: false,
  hiddenTabs: [],
  suggestions: false,
};

/**
 * The whole app at an address, with a server that says who is signed in, and
 * what that user prefers. Without preferences, that request is left to the test.
 */
export async function openApp(url: string, signedIn = true, preferences: Preferences | null = PREFERENCES) {
  const http = configureApp();
  const harness = await RouterTestingHarness.create();
  const opening = harness.navigateByUrl(url);
  await settle();
  const requestOf = (match: Parameters<HttpTestingController["match"]>[0]): Promise<TestRequest> =>
    until(`single request for ${JSON.stringify(match)}`, () => {
      const [first, ...others] = http.match(match);
      if (others.length > 0) throw new Error("There is more than one request.");
      return first;
    });
  (await requestOf("/auth/session")).flush({ signedIn });
  await opening;
  await settle();
  if (preferences) for (const request of http.match("/preferences")) request.flush(preferences);
  await settle();
  const element = harness.routeNativeElement?.ownerDocument.body;
  if (!element) throw new Error("There is no page.");

  return {
    http,
    harness,
    /** The one request like this, once it was sent. */
    requestOf,
    text: () => element.textContent.replace(/\s+/g, " "),
    /** Wait for a text that a request or a part that is still loading brings. */
    async shows(text: string): Promise<void> {
      await until(`"${text}" in: ${this.text()}`, () => this.text().includes(text) || undefined);
    },
    /** The element with this role and accessible name. Buttons and links only. */
    find: (name: string): HTMLElement | undefined =>
      [...element.querySelectorAll<HTMLElement>("button, a")].find(
        (item) => (item.getAttribute("aria-label") ?? item.textContent).replace(/\s+/g, " ").trim() === name
      ),
    query: (selector: string) => element.querySelector<HTMLElement>(selector),
    async click(name: string): Promise<void> {
      const target = await until(`"${name}" in: ${this.text()}`, () => this.find(name));
      target.click();
      await settle();
    },
    /** Open the panels of the guesses, which have what can be done about them. */
    async openPanels(): Promise<void> {
      element.querySelectorAll<HTMLElement>("app-match-note [aria-expanded=false]").forEach((button) => button.click());
      await settle();
    },
  };
}
