import { httpResource } from "@angular/common/http";
import { Component, computed, effect, inject, linkedSignal, signal, untracked } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import type { CandidatesResult, MatchChange } from "@api";
import { firstValueFrom } from "rxjs";

import { Api } from "../core/api";
import { describeError } from "../core/api-error";
import { Connections } from "../core/connections";
import { type AddPlan, plansOf, usualPlan } from "./add-plans";
import type { FixedMatch, FixMatchData } from "./fix-match";
import { nameOf } from "./heading";
import { MatchOptionView } from "./match-option";
import { changeTo, describeRestored, resultsOf, suggestedSeason, suggestionsOf } from "./match-options";
import { categoryLabel, factsOf, needsReview, REPORTED, startOf, titleOf } from "./show-view";

/** The most that the server accepts. */
export const MAX_QUERY_LENGTH = 200;

/** Everything that the user can do about a match. Closes with the changed show. */
@Component({
  selector: "app-match-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule, MatProgressBarModule, MatchOptionView],
  templateUrl: "./match-dialog.html",
  styleUrl: "./match-dialog.scss",
})
export class MatchDialog {
  private readonly api = inject(Api);
  private readonly connections = inject(Connections);
  private readonly dialog = inject<MatDialogRef<MatchDialog, FixedMatch>>(MatDialogRef);
  protected readonly data = inject<FixMatchData>(MAT_DIALOG_DATA);

  private readonly media = this.data.show.media;
  protected readonly name = nameOf(this.data.show);
  protected readonly title = titleOf(this.media);
  protected readonly facts = [startOf(this.media), categoryLabel(this.media), ...factsOf(this.media)];
  protected readonly cover = this.media.coverImage?.extraLarge;
  protected readonly isMovie = this.media.category === "movie";
  protected readonly site = this.isMovie ? "TMDB" : "TheTVDB";
  /** Only Radarr can search TMDB. */
  protected readonly canSearchTitles = computed(
    () => !this.isMovie || this.connections.status()?.radarr.state !== "not-configured"
  );
  protected readonly maxLength = MAX_QUERY_LENGTH;

  /** Apart from the search, which can fail or take longer. */
  protected readonly known = httpResource<CandidatesResult>(() => Api.candidatesRequest(this.media.id));
  protected readonly result = computed(() => (this.known.hasValue() ? this.known.value() : undefined));
  protected readonly loadError = computed(() => messageOf(this.known));

  /** Counts the searches, so that the same one can be done again. */
  private readonly asked = signal<{ query: string } | undefined>(undefined);
  protected readonly found = httpResource<CandidatesResult>(() => {
    const asked = this.asked();
    return asked && Api.candidatesRequest(this.media.id, asked.query);
  });
  protected readonly search = computed(() => (this.found.hasValue() ? this.found.value() : undefined));
  protected readonly searchError = computed(() => messageOf(this.found));

  protected readonly suggestions = computed(() => {
    const result = this.result();
    return result ? suggestionsOf(result) : [];
  });
  protected readonly results = computed(() => {
    const result = this.search();
    return result ? resultsOf(result) : [];
  });
  protected readonly searchMessage = computed(() => {
    if (this.found.isLoading()) return "Searching…";
    const search = this.search()?.search;
    if (!search) return "";
    const count = search.results.length;
    return search.message ?? (count === 1 ? "1 result" : `${count} results`);
  });

  /** What the user chose. Nothing that loads later may replace it. */
  private readonly pickedId = signal<string | undefined>(undefined);
  /** Whether that was since the last search, whose result is then not chosen by itself. */
  private hasPickedSinceSearch = false;
  protected readonly chosenId = computed(
    () => this.pickedId() ?? this.suggestions().find(({ isCurrent }) => isCurrent)?.id
  );
  protected readonly chosen = computed(() =>
    [...this.suggestions(), ...this.results()].find(({ id }) => id === this.chosenId())
  );
  protected readonly season = linkedSignal<string | undefined, number | null>({
    source: this.chosenId,
    computation: () => {
      const chosen = untracked(this.chosen);
      return chosen ? suggestedSeason(chosen.candidate) : null;
    },
  });

  protected readonly heading = !this.data.isAdding
    ? "Fix match"
    : needsReview(this.data.show)
      ? "Is this the same show?"
      : "What do you want to add?";
  /** Reported ones are certain for the server, but not for the user. */
  protected readonly isDoubtful = needsReview(this.data.show);
  protected readonly reported = this.data.show.isReported ? REPORTED : "";
  private readonly isUnchanged = computed(() => {
    const chosen = this.chosen();
    if (!chosen?.isCurrent) return false;
    const { target } = chosen.candidate;
    return target.kind === "movie" || target.season === this.season();
  });
  /** A series can be in the library without this season. */
  protected readonly willAdd = computed(() => {
    const candidate = this.chosen()?.candidate;
    return this.data.isAdding && candidate !== undefined && (candidate.kind === "series" || !candidate.inLibrary);
  });
  /** Which seasons can be added, if it is a series. */
  protected readonly plans = computed(() =>
    this.willAdd() && this.chosen()?.candidate.kind === "series" ? plansOf(this.season()) : []
  );
  /** Has to be chosen if it isn't clear what the user wants. */
  protected readonly plan = linkedSignal<number | null, AddPlan | undefined>({
    source: this.season,
    computation: usualPlan,
  });
  protected readonly planHint = computed(() => {
    if (this.plans().length === 0 || this.plan()) return "";
    return this.season() === 0
      ? "The specials of a series can include many that have nothing to do with this show."
      : "It is not known which season this is. Choose it above, or get all of them.";
  });
  protected readonly canSave = computed(() => {
    if (!this.chosen() || this.isSaving()) return false;
    if (this.willAdd()) return this.plans().length === 0 || this.plan() !== undefined;
    return this.isDoubtful || !this.isUnchanged();
  });
  protected readonly saveLabel = computed(() => {
    if (this.isUnchanged()) {
      if (!this.isDoubtful) return this.willAdd() ? "Add" : "Use this";
      return this.willAdd() ? "Yes, add it" : "Yes, that's right";
    }
    return this.willAdd() ? "Use this and add" : "Use this";
  });

  /** What was decided so far, which says what else can be done. */
  protected readonly status = computed(() => this.result()?.current.status);
  protected readonly isChosenByUser = computed(() => {
    const current = this.result()?.current;
    return current !== undefined && current.status !== "error" && current.method === "override";
  });
  protected readonly lookupError = computed(() => {
    const current = this.result()?.current;
    return current?.status === "error" ? current.message : "";
  });
  protected readonly restored = computed(() => describeRestored(this.result()?.restores ?? null));

  protected readonly isSaving = signal(false);
  protected readonly saveError = signal("");

  constructor() {
    // Someone who enters an address, or an id such as "tvdb:424536", has already
    // chosen. A plain number doesn't count, since it can also be a title.
    effect(() => {
      const search = this.search()?.search;
      const [first] = this.results();
      if (!first || this.hasPickedSinceSearch) return;
      if (search?.type === "id" || search?.type === "url") this.pickedId.set(first.id);
    });
  }

  protected choose(id: string): void {
    this.pickedId.set(id);
    this.hasPickedSinceSearch = true;
  }

  protected chooseSeason(season: number | null): void {
    const id = this.chosenId();
    if (id !== undefined) this.choose(id);
    this.season.set(season);
  }

  protected searchFor(query: string): void {
    const trimmed = query.trim();
    if (!trimmed) return;
    this.hasPickedSinceSearch = false;
    this.asked.set({ query: trimmed });
  }

  protected save(): void {
    const candidate = this.chosen()?.candidate;
    if (!candidate || !this.canSave()) return;
    const add = this.willAdd();
    // It was only asked which seasons to add.
    if (add && this.isUnchanged() && !this.isDoubtful) {
      this.dialog.close({ show: this.data.show, add, plan: this.plan() });
    } else {
      void this.change(changeTo(candidate, this.season()), add);
    }
  }

  protected choosePlan(key: string): void {
    const id = this.chosenId();
    if (id !== undefined) this.choose(id);
    this.plan.set(this.plans().find((plan) => plan.key === key));
  }

  protected async change(change: MatchChange | "automatic", add = false): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    this.saveError.set("");
    // Its result would be lost.
    this.dialog.disableClose = true;
    try {
      const { id } = this.media;
      const request = change === "automatic" ? this.api.resetMatch(id) : this.api.changeMatch(id, change);
      this.dialog.close({ show: await firstValueFrom(request), add, plan: add ? this.plan() : undefined });
    } catch (error) {
      this.saveError.set(describeError(error).message);
    } finally {
      this.dialog.disableClose = false;
      this.isSaving.set(false);
    }
  }
}

function messageOf(resource: { isLoading: () => boolean; error: () => Error | undefined }): string {
  const error = resource.isLoading() ? undefined : resource.error();
  return error ? describeError(error).message : "";
}
