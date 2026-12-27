import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { provideAppInitializer } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MATERIAL_ANIMATIONS } from "@angular/material/core";
import { provideRouter, withComponentInputBinding } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";

import { routes } from "../app/app.routes";
import { apiInterceptor } from "../app/core/api-interceptor";
import { registerIcons } from "../app/core/icons";
// Loaded on demand by the app, but here at once so that tests need not wait.
import "../app/login/login";
import "../app/season/confirm-match";
import "../app/season/season-page";
import "../app/shell/about";

export function configureApp(): HttpTestingController {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes, withComponentInputBinding()),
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

/** The whole app at an address, with a server that says who is signed in. */
export async function openApp(url: string, signedIn = true) {
  const http = configureApp();
  const harness = await RouterTestingHarness.create();
  const opening = harness.navigateByUrl(url);
  await settle();
  http.expectOne("/auth/session").flush({ signedIn });
  await opening;
  await settle();
  const element = harness.routeNativeElement?.ownerDocument.body;
  if (!element) throw new Error("There is no page.");

  return {
    http,
    harness,
    text: () => element.textContent.replace(/\s+/g, " "),
    /** The element with this role and accessible name. Buttons and links only. */
    find: (name: string): HTMLElement | undefined =>
      [...element.querySelectorAll<HTMLElement>("button, a")].find(
        (item) => (item.getAttribute("aria-label") ?? item.textContent).replace(/\s+/g, " ").trim() === name
      ),
    query: (selector: string) => element.querySelector<HTMLElement>(selector),
    async click(name: string): Promise<void> {
      const target = this.find(name);
      if (!target) throw new Error(`There is no "${name}" in: ${this.text()}`);
      target.click();
      await settle();
    },
  };
}
