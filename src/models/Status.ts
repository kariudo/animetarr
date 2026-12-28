import type { DataLifetime } from "./api";

export type ServiceState =
  | "connected"
  /** It can't be reached, doesn't answer, or answers with an error. */
  | "unreachable"
  | "wrong-api-key"
  /** It works, but a setting is wrong, such as its address or the root folder. */
  | "misconfigured"
  /** Animetarr has no settings for it, which is fine if it isn't wanted. */
  | "not-configured"
  /** Nothing has been asked of it recently. */
  | "not-checked";

/** One setting that was compared with the service. */
export interface SettingCheck {
  setting: "quality-profile" | "root-folder";
  /** Null if it could not be checked. */
  ok: boolean | null;
  /** What is wrong, for the user. Null if nothing is. */
  reason: string | null;
}

/** Whether a service can be used. It never holds keys, addresses or paths. */
export interface ServiceStatus {
  state: ServiceState;
  /** Why it is in this state, for the user. Null if there is nothing to say. */
  reason: string | null;
  /** When it was last asked something, as an ISO date. Null if it never was. */
  lastChecked: string | null;
  version?: string;
  checks?: SettingCheck[];
}

export interface Status {
  /** How long saved data lasts, so that the UI can tell if it needs a volume. */
  dataLifetime: DataLifetime;
  sonarr: ServiceStatus;
  radarr: ServiceStatus;
  tvdb: ServiceStatus;
  anilist: ServiceStatus;
}
