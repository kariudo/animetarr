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
    return this.http.post("/series", request);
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
