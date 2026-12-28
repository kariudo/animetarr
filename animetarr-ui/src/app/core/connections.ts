import { DOCUMENT } from "@angular/common";
import { computed, DestroyRef, effect, inject, Injectable, signal } from "@angular/core";
import type { ServiceState, ServiceStatus, Status } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "./api";
import { describeError } from "./api-error";

/** The names of the services, in the order in which they are shown. */
export const SERVICES = [
  { key: "sonarr", name: "Sonarr" },
  { key: "radarr", name: "Radarr" },
  { key: "tvdb", name: "TheTVDB" },
  { key: "anilist", name: "AniList" },
] as const satisfies readonly { key: keyof Status; name: string }[];

/** How often to look whether a problem is over. */
const INTERVAL_MS = 60_000;

/** Whether nothing can be done with a service in this state, although it is set up. */
export function isBroken(state: ServiceState): boolean {
  return state === "unreachable" || state === "wrong-api-key" || state === "misconfigured";
}

function describeProblem(name: string, service: ServiceStatus | undefined): string {
  if (!service || !isBroken(service.state)) return "";
  return service.reason ?? `${name} can't be used at the moment.`;
}

/** What the server says about Sonarr and the other services that it needs. */
@Injectable({ providedIn: "root" })
export class Connections {
  private readonly api = inject(Api);
  private readonly document = inject(DOCUMENT);

  /** Undefined until the server has said it. */
  readonly status = signal<Status | undefined>(undefined);
  /** Why the server could not say it the last time, or empty. */
  readonly error = signal("");
  readonly isChecking = signal(false);
  private loadedAt = 0;
  private latest = 0;

  /** The names of the services that have a problem. */
  readonly problems = computed(() => {
    const status = this.status();
    return status ? SERVICES.filter(({ key }) => isBroken(status[key].state)).map(({ name }) => name) : [];
  });

  /** Why nothing can be added to Sonarr now, or empty. */
  readonly sonarrProblem = computed(() => describeProblem("Sonarr", this.status()?.sonarr));
  /** The same for Radarr. Also empty if it isn't set up. */
  readonly radarrProblem = computed(() => describeProblem("Radarr", this.status()?.radarr));
  readonly isRadarrMissing = computed(() => this.status()?.radarr.state === "not-configured");

  constructor() {
    const loadIfOld = () => {
      const isVisible = this.document.visibilityState === "visible";
      if (isVisible && Date.now() - this.loadedAt >= INTERVAL_MS) void this.load();
    };
    effect((onCleanup) => {
      if (this.problems().length === 0 && !this.error()) return;
      const timer = setInterval(loadIfOld, INTERVAL_MS);
      onCleanup(() => clearInterval(timer));
    });
    this.document.addEventListener("visibilitychange", loadIfOld);
    inject(DestroyRef).onDestroy(() => this.document.removeEventListener("visibilitychange", loadIfOld));
  }

  /** @param refresh Check again, instead of using a recent result of the server. */
  async load(refresh = false): Promise<void> {
    const turn = ++this.latest;
    this.loadedAt = Date.now();
    this.isChecking.set(true);
    try {
      const status = await firstValueFrom(this.api.status(refresh));
      if (turn !== this.latest) return;
      this.status.set(status);
      this.error.set("");
    } catch (error) {
      const { status, message } = describeError(error);
      // With 401, the sign-in page has already opened.
      if (turn === this.latest && status !== 401) this.error.set(message);
    } finally {
      if (turn === this.latest) this.isChecking.set(false);
    }
  }
}
