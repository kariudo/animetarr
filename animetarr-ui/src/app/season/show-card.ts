import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { CorrectedShow } from "@api";

import { BlockNote } from "../blocks/block-note";
import { Connections } from "../core/connections";
import { plansOf, usualPlan } from "./add-plans";
import { AcceptMatch, guessOf } from "./accept-match";
import { AddShow } from "./add-show";
import { FixMatch } from "./fix-match";
import { headingOf, isCertain, nameOf, textOf } from "./heading";
import { MatchMenu } from "./match-menu";
import { MatchNote } from "./match-note";
import { RemoveSeries } from "./remove-series";
import { ShowDialogs } from "./show-dialogs";
import { SuggestionNote } from "./suggestion-note";
import {
  categoryLabel,
  factsOf,
  isMissing,
  type ListedShow,
  missingFrom,
  needsReview,
  scoreOf,
  shortFact,
  seasonName,
  seriesOf,
  shortNumber,
  startOf,
  trailerIdOf,
  trailerSearch,
  unsupportedReason,
} from "./show-view";

/** How long to wait before a cover that failed is loaded again. */
const COVER_RETRY_MS = [3_000, 15_000, 60_000];

@Component({
  selector: "app-show-card",
  imports: [BlockNote, MatButtonModule, MatchMenu, MatchNote, MatIconModule, MatMenuModule, MatTooltipModule, SuggestionNote],
  templateUrl: "./show-card.html",
  styleUrl: "./show-card.scss",
})
export class ShowCard {
  protected readonly addShow = inject(AddShow);
  private readonly connections = inject(Connections);

  private readonly destroyRef = inject(DestroyRef);
  private readonly fixMatch = inject(FixMatch);
  protected readonly acceptMatch = inject(AcceptMatch);
  protected readonly dialogs = inject(ShowDialogs);
  protected readonly removeSeries = inject(RemoveSeries);
  private readonly note = viewChild(MatchNote);
  private readonly menu = viewChild(MatchMenu);
  private readonly details = viewChild.required<ElementRef<HTMLElement>>("details");
  private readonly title = viewChild.required<ElementRef<HTMLElement>>("title");
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly show = input.required<ListedShow>();
  /** Whether to say why it is suggested, in one line or in full. */
  readonly withSuggestion = input<"none" | "line" | "full">("none");
  /** The user changed its match. */
  readonly corrected = output<CorrectedShow>();
  /** The user wants to block its franchise. */
  readonly block = output();
  /** The user said that it is not to be suggested, or that it is again. */
  readonly dismiss = output<boolean>();

  protected readonly media = computed(() => this.show().media);
  protected readonly heading = computed(() => headingOf(this.show()));
  protected readonly name = computed(() => nameOf(this.show()));
  protected readonly isCertain = computed(() => isCertain(this.show()));
  /** The rest of a double click must not hit what has moved to where "Accept" was, on this card or the next one. */
  protected readonly isSettling = computed(() => this.acceptMatch.isSettling());
  protected readonly shortFact = shortFact;
  protected readonly facts = computed(() => [categoryLabel(this.media()), ...factsOf(this.media())]);
  protected readonly start = computed(() => startOf(this.media()));
  protected readonly description = computed(() => textOf(this.show()));
  /** On AniList. Nothing while there is none, or nobody has it on a list. */
  protected readonly score = computed(() => scoreOf(this.media()));
  protected readonly popularity = computed(() => {
    const { popularity } = this.media();
    return popularity && { short: shortNumber(popularity), full: popularity.toLocaleString("en") };
  });
  protected readonly hasTrailer = computed(() => trailerIdOf(this.media()) !== undefined);
  protected readonly trailerSearch = computed(() => trailerSearch(this.media()));
  protected readonly unsupported = computed(() =>
    this.show().blockedBy ? undefined : unsupportedReason(this.show(), this.connections.isRadarrMissing())
  );
  protected readonly isMissing = computed(() => isMissing(this.show()));
  protected readonly isDoubtful = computed(() => needsReview(this.show()));
  private readonly inLibraryNow = computed(() => this.addShow.libraryOf(this.show()));
  protected readonly isInSonarr = computed(
    () => seriesOf(this.show().match) !== undefined && this.inLibraryNow().inLibrary === true
  );
  protected readonly missing = computed(() => missingFrom(this.inLibraryNow()));
  /** Whether it is in Sonarr's hands, unless someone wants to know at once. */
  protected readonly isAwaited = computed(
    () => this.inLibraryNow().librarySeason === "awaited" && !this.hasToAsk()
  );
  protected readonly library = computed(() =>
    this.show().match.target?.kind === "movie" ? "Radarr" : "Sonarr"
  );
  /** Which seasons can be added, the usual ones first. None for a movie. */
  protected readonly plans = computed(() => {
    const series = seriesOf(this.show().match);
    return series ? plansOf(series.season) : [];
  });
  /** Whether something can be said or done about its match. Music videos are never looked for. */
  protected readonly hasMatchNote = computed(() => {
    const { blockedBy, media } = this.show();
    return !blockedBy && !this.isCertain() && (media.category !== "music" || this.isDoubtful());
  });
  protected readonly isMatchOpen = linkedSignal({ source: this.hasMatchNote, computation: () => false });
  /**
   * How high the part above the note on the match has to stay, so that the
   * button that opens the reasons doesn't move away from the pointer.
   */
  protected readonly heldHeight = linkedSignal<boolean, number | undefined>({
    source: this.hasMatchNote,
    computation: () => undefined,
  });
  /** Such as "season 2", if Sonarr has the series but doesn't get that. */
  protected readonly missingName = computed(() => {
    const season = seriesOf(this.show().match)?.season;
    return this.missing() && season ? seasonName(season).toLowerCase() : "";
  });
  protected readonly addLabel = computed(() =>
    this.missingName() && !this.hasToAsk() ? `Add ${this.missingName()} of` : "Add"
  );
  /**
   * For a sequel, whether to get the seasons after it too, which can be turned
   * off before it is added. Undefined where that is no question.
   */
  protected readonly wantsLater = signal(true);
  protected readonly followsLater = computed(() => {
    const season = seriesOf(this.show().match)?.season ?? 0;
    const state = this.addState();
    const canAdd = state === "possible" || state === "adding";
    return canAdd && season > 1 && !this.hasToAsk() && !this.isAwaited() ? this.wantsLater() : undefined;
  });
  /** What the button adds. */
  protected readonly usual = computed(() => {
    const wanted = this.followsLater() === false ? "only" : "later";
    return this.plans().find(({ key }) => key === wanted);
  });
  /** If the match is doubtful, or if it isn't known which season it is. */
  protected readonly hasToAsk = computed(() => {
    const series = seriesOf(this.show().match);
    return this.isDoubtful() || (series !== undefined && !usualPlan(series.season));
  });
  protected readonly addState = computed(() => {
    const state = this.addShow.stateOf(this.show());
    // First, it has to be shown again.
    return this.show().blockedBy && state === "possible" ? "impossible" : state;
  });
  protected readonly hasCover = signal(true);
  private coverFailures = 0;
  private coverTimer?: ReturnType<typeof setTimeout>;

  private readonly addParts = viewChild<string, ElementRef<HTMLElement>>("addParts", { read: ElementRef });
  private readonly missingText = viewChild<string, ElementRef<HTMLElement>>("missingText", { read: ElementRef });
  private readonly inLibrary = viewChild<string, ElementRef<HTMLElement>>("inLibrary", { read: ElementRef });

  constructor() {
    const injector = inject(Injector);
    this.destroyRef.onDestroy(() => clearTimeout(this.coverTimer));
    effect((onCleanup) => {
      if (this.heldHeight() === undefined) return;
      const listening = new AbortController();
      const { signal } = listening;
      const card = this.host.nativeElement;
      const release = () => this.heldHeight.set(undefined);
      // While it is open, that would move the reasons that someone reads.
      const releaseIfClosed = () => {
        if (!this.isMatchOpen()) release();
      };
      card.addEventListener("pointerleave", releaseIfClosed, { signal });
      card.addEventListener(
        "focusout",
        ({ relatedTarget }) => {
          if (relatedTarget instanceof Node && !card.contains(relatedTarget)) releaseIfClosed();
        },
        { signal }
      );
      // Its texts have other lines then.
      window.addEventListener("resize", release, { signal });
      onCleanup(() => listening.abort());
    });
    // The buttons disappear once the show was added, and the focus with it. So
    // someone who uses a keyboard would have to start again from the top.
    effect(() => {
      const state = this.addState();
      if (state !== "in-library" && state !== "impossible") return;
      const buttons = untracked(this.addParts)?.nativeElement;
      if (!buttons?.contains(document.activeElement)) return;
      afterNextRender(() => (this.inLibrary() ?? this.missingText())?.nativeElement.focus(), { injector });
    });
  }

  /** Whether its match only has to be accepted. */
  readonly hasGuess = computed(() => guessOf(this.show()) !== undefined);

  /** Show or hide the reasons for its match. */
  protected toggleMatch(isOpen: boolean): void {
    this.heldHeight.set(this.details().nativeElement.offsetHeight);
    this.isMatchOpen.set(isOpen);
  }

  /** Put the focus on what can be done about its match. */
  focusMatch(isMoving = false): void {
    if (this.hasGuess()) this.note()?.focus(isMoving);
    else this.menu()?.focus();
  }

  /** To go on from here, after another card has left. */
  focus(): void {
    this.title().nativeElement.focus({ preventScroll: true });
  }

  hasFocus(active: Element | null): boolean {
    return this.host.nativeElement.contains(active);
  }

  /** Add the show, after asking what is not certain. */
  protected async add(): Promise<void> {
    if (this.addShow.problemWith(this.show())) return;
    if (this.hasToAsk()) await this.fix(true);
    else if (this.isAwaited()) await this.addShow.lookAgain(this.show());
    else await this.addShow.add(this.show(), this.usual());
  }

  protected async fix(isAdding = false): Promise<void> {
    const before = this.show();
    if (this.acceptMatch.isSaving(before)) return;
    const fixed = await this.fixMatch.open(before, isAdding, () => !this.destroyRef.destroyed);
    if (!fixed) return;
    this.corrected.emit(fixed.show);
    // The dialog doesn't save a match that stays as it is.
    if (fixed.add) await this.addShow.add(fixed.show, fixed.plan, fixed.show !== before);
  }

  /** Browsers don't try again, and a lost connection is often back soon. */
  protected retryCover(): void {
    this.hasCover.set(false);
    const delay = COVER_RETRY_MS.at(this.coverFailures++);
    if (delay !== undefined) this.coverTimer = setTimeout(() => this.hasCover.set(true), delay);
  }
}
