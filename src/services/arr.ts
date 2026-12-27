// What Radarr has in common with Sonarr, which it was made from: how it fails.
// sonarr.ts has its own copy of these for now.
import { UpstreamError } from "../errors";
import {
  aspNetFailureSchema,
  type ServiceStatus,
  type SonarrFailure,
  sonarrFailureSchema,
} from "../models";

export interface ArrService {
  /** Its name, such as "Radarr". */
  name: string;
  /** What its settings start with, such as "RADARR". */
  prefix: string;
}

export function unexpectedReply({ name, prefix }: ArrService): UpstreamError {
  return new UpstreamError(
    name,
    "invalid-response",
    `${name} sent an unexpected reply. Check ${prefix}_API_BASE_URL.`
  );
}

/** Say which setting to check, where the error shows it. */
export function explainFailure(service: ArrService, error: unknown): never {
  if (!(error instanceof UpstreamError)) throw error;
  const { name, prefix } = service;
  const { upstreamStatus = 0 } = error;
  const status = { upstreamStatus };
  if (upstreamStatus === 401 || upstreamStatus === 403) {
    throw new UpstreamError(
      name,
      "status",
      `${name} rejected the API key. Check ${prefix}_API_KEY.`,
      status
    );
  }
  if (upstreamStatus >= 300 && upstreamStatus < 400) {
    throw new UpstreamError(
      name,
      "status",
      `${name}'s address redirects to a different one, which is not followed. Set ${prefix}_API_BASE_URL to the final address.`,
      status
    );
  }
  if (upstreamStatus === 404 || error.kind === "invalid-response") throw unexpectedReply(service);
  throw error;
}

/** Whether the service is down, or a setting is wrong. */
export function describeFailure(
  service: ArrService,
  error: unknown
): Pick<ServiceStatus, "state" | "reason"> {
  try {
    explainFailure(service, error);
  } catch (explained) {
    if (!(explained instanceof UpstreamError)) throw explained;
    const { upstreamStatus: status, kind, message: reason } = explained;
    if (status === 401 || status === 403) return { state: "wrong-api-key", reason };
    const isRedirect = status !== undefined && status >= 300 && status < 400;
    const isWrong = isRedirect || kind === "invalid-response";
    return { state: isWrong ? "misconfigured" : "unreachable", reason };
  }
}

/** The reasons in a refusal: a list, a single message, or ASP.NET's own format. */
export function failuresIn(body: unknown): SonarrFailure[] {
  const { data: aspNet } = aspNetFailureSchema.safeParse(body);
  if (aspNet?.errors || aspNet?.title) {
    const reasons = Object.values(aspNet.errors ?? {}).flat();
    if (reasons.length === 0 && aspNet.title) reasons.push(aspNet.title);
    return reasons.map((errorMessage) => ({ errorMessage, errorCode: undefined }));
  }
  const items: unknown[] = Array.isArray(body) ? body : [body];
  return items.flatMap((item) => sonarrFailureSchema.safeParse(item).data ?? []);
}

/** A path without the differences that the services ignore as well. */
export function comparablePath(path: string): string {
  const isWindows = /^([a-z]:|\\\\)/i.test(path);
  const text = path.trim().replace(isWindows ? /[\\/]+$/ : /\/+$/, "");
  return isWindows ? text.toLowerCase() : text;
}
