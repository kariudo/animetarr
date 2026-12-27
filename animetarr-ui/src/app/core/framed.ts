import { InjectionToken } from "@angular/core";

/** Whether another page shows this one in a frame, such as a dashboard. */
export const IS_FRAMED = new InjectionToken<boolean>("IS_FRAMED", {
  providedIn: "root",
  factory: () => window.self !== window.top,
});
