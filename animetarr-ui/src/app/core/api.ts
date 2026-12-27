import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import type {
  AddSeriesRequest,
  SessionInfo,
  SignInRequest,
  SupportPromptAnswer,
  SupportVisitRequest,
} from "@api";
import type { Observable } from "rxjs";

import type { Season } from "./season";

/**
 * For slow requests, in case the connection has quietly died. When adding, the
 * server waits for Sonarr for two minutes at most (two lookups and the add).
 */
export const TIMEOUT_MS = 180_000;

/**
 * The requests to the server. Their types are the server's own, and both are
 * always the same version, so the answers are not checked again.
 */
@Injectable({ providedIn: "root" })
export class Api {
  private readonly http = inject(HttpClient);

  /** For a resource, which cancels the request when the season changes. */
  static seasonUrl({ year, name }: Season): string {
    return `/seasons/${year}/${name}`;
  }

  session(): Observable<SessionInfo> {
    return this.http.get<SessionInfo>("/auth/session");
  }

  signIn(request: SignInRequest): Observable<unknown> {
    return this.http.post("/auth/session", request);
  }

  signOut(): Observable<unknown> {
    return this.http.delete("/auth/session");
  }

  addSeries(request: AddSeriesRequest): Observable<unknown> {
    return this.http.post("/series", request, { timeout: TIMEOUT_MS });
  }

  version(): Observable<string> {
    return this.http.get<string>("/version");
  }

  recordVisit(request: SupportVisitRequest): Observable<SupportPromptAnswer> {
    return this.http.post<SupportPromptAnswer>("/support/visits", request);
  }

  claimSupportPrompt(): Observable<SupportPromptAnswer> {
    return this.http.post<SupportPromptAnswer>("/support/prompt", {});
  }
}
