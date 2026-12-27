import type { UpstreamError } from "../errors";
import type { ServiceStatus, Status } from "../models";
import type { Sonarr } from "./sonarr";

/** How long a result is good for, unless a new one is asked for. */
const LIFETIME_MS = 60_000;
/** However often a new one is asked for, check only this often. */
const MIN_INTERVAL_MS = 10_000;
/** Older calls say little about whether a service works now. */
const RECENT_MS = 60 * 60 * 1000;

/**
 * Remembers how the last request to a service went, so that its status is known
 * without asking it anything. Pass `record` to its client as `onResult`.
 */
export class RecentCalls {
  private last?: { at: number; error?: UpstreamError };

  /**
   * @param keySetting The setting with the key of the service, if it needs one.
   * @param findWarning Returns what is wrong although the service works.
   */
  constructor(
    private readonly service: string,
    private readonly keySetting?: string,
    private readonly findWarning?: () => string | undefined
  ) {}

  readonly record = (error?: UpstreamError): void => {
    this.last = { at: Date.now(), error };
  };

  status(): ServiceStatus {
    if (!this.last) {
      return { state: "not-checked", reason: "It has not been needed yet.", lastChecked: null };
    }
    const { at, error } = this.last;
    const lastChecked = new Date(at).toISOString();
    if (Date.now() - at > RECENT_MS) {
      return { state: "not-checked", reason: "It has not been needed recently.", lastChecked };
    }
    // Not having something is an ordinary answer.
    if (!error || error.upstreamStatus === 404) {
      return { state: "connected", reason: this.findWarning?.() ?? null, lastChecked };
    }
    if (error.upstreamStatus === 401 && this.keySetting) {
      const reason = `${this.service} rejected the API key. Check ${this.keySetting}.`;
      return { state: "wrong-api-key", reason, lastChecked };
    }
    return { state: "unreachable", reason: error.message, lastChecked };
  }
}

export interface StatusServices {
  sonarr: Pick<Sonarr, "check">;
  tvdb: RecentCalls;
  anilist: RecentCalls;
}

/** Reports whether the services that Animetarr depends on can be used. */
export class StatusService {
  private sonarrStatus?: { at: number; status: ServiceStatus };
  private checking?: Promise<ServiceStatus>;

  constructor(private readonly services: StatusServices) {}

  /**
   * @param refresh Check again even if there is a recent result. That is limited
   * to once in a while, whoever asks. The others only report their last call,
   * so for them it makes no difference.
   */
  async get(refresh = false): Promise<Status> {
    return {
      sonarr: await this.getSonarr(refresh ? MIN_INTERVAL_MS : LIFETIME_MS),
      radarr: {
        state: "not-configured",
        reason: "Adding movies to Radarr is not supported yet.",
        lastChecked: null,
      },
      tvdb: this.services.tvdb.status(),
      anilist: this.services.anilist.status(),
    };
  }

  private async getSonarr(maxAgeMs: number): Promise<ServiceStatus> {
    if (this.sonarrStatus && Date.now() - this.sonarrStatus.at < maxAgeMs) {
      return this.sonarrStatus.status;
    }
    // Everybody who asks in the meantime waits for the same check.
    this.checking ??= this.checkSonarr().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async checkSonarr(): Promise<ServiceStatus> {
    const result = await this.services.sonarr.check();
    const at = Date.now();
    const status = { ...result, lastChecked: new Date(at).toISOString() };
    this.sonarrStatus = { at, status };
    return status;
  }
}
