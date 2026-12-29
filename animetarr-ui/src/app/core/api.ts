import { HttpClient, HttpErrorResponse, type HttpResourceRequest } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import type {
  AddBlockRequest,
  AddMovieRequest,
  AddPasskeyRequest,
  AddSeriesRequest,
  BlockEntry,
  BlockList,
  BlockPreview,
  CorrectedShow,
  MatchChange,
  MovieAdded,
  Passkey,
  PasskeyOptions,
  PasskeyOptionsRequest,
  PasskeySignInInfo,
  PasskeySignInRequest,
  Preferences,
  PreferencesChange,
  PublicKeyCredentialRequestOptionsJSON,
  RenamePasskeyRequest,
  SeasonResult,
  SeasonsAdded,
  SeriesInSonarr,
  SeriesRemoved,
  SessionInfo,
  SignInRequest,
  Status,
  SupportPromptAnswer,
  SupportVisitRequest,
} from "@api";
import { map, mergeMap, type Observable, of, type OperatorFunction, throwError } from "rxjs";

import type { Season } from "./season";

/**
 * For slow requests, in case the connection has quietly died.
 */
export const TIMEOUT_MS = 180_000;
/** Sonarr may have to finish something and update the series from TheTVDB first. */
const ADD_TIMEOUT_MS = 300_000;

/** Something between here and the server, such as a proxy, can answer instead. */
function having<T extends object>(...names: (keyof T & string)[]): OperatorFunction<T | null, T> {
  return mergeMap((answer) =>
    answer !== null && names.every((name) => answer[name] !== undefined)
      ? of(answer)
      : throwError(() => new HttpErrorResponse({ status: 200, error: answer }))
  );
}

/**
 * The requests to the server. Their types are the server's own, and both are
 * always the same version, so the answers are not checked again. Except where
 * the user would be told that something was added or removed.
 */
@Injectable({ providedIn: "root" })
export class Api {
  private readonly http = inject(HttpClient);

  /** For a resource, which cancels the request when the season changes. */
  static seasonUrl({ year, name }: Season): string {
    return `/seasons/${year}/${name}`;
  }

  /** For a resource: the season with the shows that still air from earlier ones. */
  static earlierUrl(season: Season): string {
    return `${Api.seasonUrl(season)}?continuing=true`;
  }

  /** The same as for the resources. @param url From `seasonUrl` or `earlierUrl`. */
  season(url: string): Observable<SeasonResult> {
    return this.http.get<SeasonResult>(url, { timeout: TIMEOUT_MS }).pipe(having<SeasonResult>("shows"));
  }

  /** For a resource: what a show may be, and what a search finds. */
  static candidatesRequest(anilistId: number, query?: string): HttpResourceRequest {
    return {
      url: `/matches/${anilistId}/candidates`,
      params: query === undefined ? {} : { q: query },
      timeout: TIMEOUT_MS,
    };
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

  passkeySignInInfo(): Observable<PasskeySignInInfo> {
    return this.http.get<PasskeySignInInfo>("/auth/passkey");
  }

  passkeySignInOptions(): Observable<PublicKeyCredentialRequestOptionsJSON> {
    return this.http.post<PublicKeyCredentialRequestOptionsJSON>("/auth/passkey/options", {});
  }

  signInWithPasskey(request: PasskeySignInRequest): Observable<unknown> {
    return this.http.post("/auth/passkey", request);
  }

  passkeyOptions(request: PasskeyOptionsRequest): Observable<PasskeyOptions> {
    return this.http.post<PasskeyOptions>("/passkeys/options", request);
  }

  addPasskey(request: AddPasskeyRequest): Observable<Passkey> {
    return this.http.post<Passkey>("/passkeys", request);
  }

  renamePasskey(id: string, request: RenamePasskeyRequest): Observable<unknown> {
    return this.http.patch(`/passkeys/${id}`, request);
  }

  removePasskey(id: string): Observable<unknown> {
    return this.http.delete(`/passkeys/${id}`);
  }

  addSeries(request: AddSeriesRequest): Observable<SeasonsAdded> {
    return this.http
      .post<SeasonsAdded>("/series", request, { timeout: ADD_TIMEOUT_MS })
      .pipe(having<SeasonsAdded>("message", "seasons", "knownSeasons"));
  }

  /** What to know about a series before it is removed. */
  seriesInSonarr(tvdbId: number): Observable<SeriesInSonarr> {
    return this.http.get<SeriesInSonarr>(`/series/${tvdbId}`, { timeout: TIMEOUT_MS }).pipe(having<SeriesInSonarr>("title"));
  }

  /** Remove a whole series from Sonarr. */
  removeSeries(tvdbId: number, deleteFiles: boolean): Observable<SeriesRemoved> {
    return this.http
      .delete<SeriesRemoved>(`/series/${tvdbId}`, { params: { deleteFiles }, timeout: ADD_TIMEOUT_MS })
      .pipe(having<SeriesRemoved>("message", "outcome"));
  }

  addMovie(request: AddMovieRequest): Observable<MovieAdded> {
    return this.http
      .post<MovieAdded>("/movies", request, { timeout: ADD_TIMEOUT_MS })
      .pipe(having<MovieAdded>("message", "outcome"));
  }

  /** @param unlessDecided Leave what the user has decided before, and return that. */
  changeMatch(anilistId: number, change: MatchChange, unlessDecided = false): Observable<CorrectedShow> {
    const url = `/matches/${anilistId}${unlessDecided ? "?unless-decided=true" : ""}`;
    return this.http.put<CorrectedShow>(url, change, { timeout: TIMEOUT_MS });
  }

  /** Go back to the automatic match. */
  resetMatch(anilistId: number): Observable<CorrectedShow> {
    return this.http.delete<CorrectedShow>(`/matches/${anilistId}`, { timeout: TIMEOUT_MS });
  }

  blocks(): Observable<BlockList> {
    return this.http.get<BlockList>("/blocks", { timeout: TIMEOUT_MS });
  }

  /** What blocking the franchise of a show would cover, and what of it is in a season. */
  blockPreview(anilistId: number, season?: Season): Observable<BlockPreview> {
    const params = { anilistId, ...(season ? { year: season.year, season: season.name } : {}) };
    return this.http.get<BlockPreview>("/blocks/preview", { params, timeout: TIMEOUT_MS });
  }

  /** `isNew` is false if an entry covered the show already, which is then the one returned. */
  addBlock(request: AddBlockRequest): Observable<{ entry: BlockEntry; isNew: boolean }> {
    return this.http.post<BlockEntry>("/blocks", request, { observe: "response", timeout: TIMEOUT_MS }).pipe(
      mergeMap(({ body, status }) => of(body).pipe(having<BlockEntry>("id", "name"), map((entry) => ({ entry, isNew: status === 201 }))))
    );
  }

  removeBlock(id: number): Observable<unknown> {
    return this.http.delete(`/blocks/${id}`, { timeout: TIMEOUT_MS });
  }

  /** Don't offer the larger franchise that an entry is a part of any more. */
  declineWiderBlock(id: number): Observable<BlockEntry> {
    return this.http.delete<BlockEntry>(`/blocks/${id}/wider`, { timeout: TIMEOUT_MS });
  }

  /** List one show of a blocked franchise all the same. */
  addBlockException(id: number, anilistId: number): Observable<BlockEntry> {
    return this.http.put<BlockEntry>(`/blocks/${id}/exceptions/${anilistId}`, {}, { timeout: TIMEOUT_MS });
  }

  removeBlockException(id: number, anilistId: number): Observable<BlockEntry> {
    return this.http.delete<BlockEntry>(`/blocks/${id}/exceptions/${anilistId}`, { timeout: TIMEOUT_MS });
  }

  /** Remember that a show is not for the user, or no longer. */
  dismissSuggestion(anilistId: number, isDismissed: boolean): Observable<unknown> {
    const url = `/suggestions/dismissed/${anilistId}`;
    const options = { timeout: 10_000 };
    return isDismissed ? this.http.put(url, {}, options) : this.http.delete(url, options);
  }

  /** @param refresh Check again, instead of using a recent result. */
  status(refresh: boolean): Observable<Status> {
    return this.http.get<Status>("/status", { params: { refresh }, timeout: TIMEOUT_MS });
  }

  version(): Observable<string> {
    return this.http.get<string>("/version");
  }

  /** The page waits for it, although it can do without. So it gives up soon. */
  preferences(): Observable<Preferences> {
    return this.http.get<Preferences>("/preferences", { timeout: 2_500 });
  }

  /** Only what is given is changed. */
  changePreferences(change: PreferencesChange): Observable<unknown> {
    return this.http.patch("/preferences", change, { timeout: 10_000 });
  }

  recordVisit(request: SupportVisitRequest): Observable<SupportPromptAnswer> {
    return this.http.post<SupportPromptAnswer>("/support/visits", request);
  }

  claimSupportPrompt(): Observable<SupportPromptAnswer> {
    return this.http.post<SupportPromptAnswer>("/support/prompt", {});
  }
}
