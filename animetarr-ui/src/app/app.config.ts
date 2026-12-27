import { provideHttpClient, withInterceptors } from "@angular/common/http";
import {
  type ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from "@angular/core";
import { MAT_ICON_DEFAULT_OPTIONS } from "@angular/material/icon";
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from "@angular/router";

import { routes } from "./app.routes";
import { apiInterceptor } from "./core/api-interceptor";
import { registerIcons } from "./core/icons";
import { Theme } from "./core/theme";

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withInMemoryScrolling({ scrollPositionRestoration: "enabled" })
    ),
    provideHttpClient(withInterceptors([apiInterceptor])),
    provideAppInitializer(() => {
      registerIcons();
      inject(Theme);
      forgetStoredPassword();
    }),
    { provide: MAT_ICON_DEFAULT_OPTIONS, useValue: { fontSet: "none" } },
  ],
};

/** The UI from before 3.0 kept the password here to stay signed in. */
function forgetStoredPassword(): void {
  try {
    localStorage.removeItem("credentials");
  } catch {
    // Storage is blocked, so there is nothing in it.
  }
}
