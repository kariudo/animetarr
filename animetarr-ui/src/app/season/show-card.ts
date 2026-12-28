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
  output,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { CorrectedShow } from "@api";

import { AddShow } from "./add-show";
import { FixMatch } from "./fix-match";
import { MatchNote } from "./match-note";
import { ShowDialogs } from "./show-dialogs";
import {
  categoryLabel,
  descriptionOf,
  factsOf,
  type ListedShow,
  missingSeason,
  needsReview,
  scoreOf,
  seriesOf,
  shortNumber,
  startOf,
  titleOf,
  trailerIdOf,
  trailerSearch,
  unsupportedReason,
} from "./show-view";

/** How long to wait before a cover that failed is loaded again. */
const COVER_RETRY_MS = [3_000, 15_000, 60_000];

@Component({
  selector: "app-show-card",
  imports: [MatButtonModule, MatchNote, MatIconModule, MatTooltipModule],
  templateUrl: "./show-card.html",
  styleUrl: "./show-card.scss",
})
export class ShowCard {
  protected readonly addShow = inject(AddShow);

  private readonly fixMatch = inject(FixMatch);
  protected readonly dialogs = inject(ShowDialogs);

  readonly show = input.required<ListedShow>();
  /** The user changed its match. */
  readonly corrected = output<CorrectedShow>();

  protected readonly media = computed(() => this.show().media);
  protected readonly title = computed(() => titleOf(this.media()));
  protected readonly category = computed(() => categoryLabel(this.media()));
  protected readonly facts = computed(() => factsOf(this.media()));
  protected readonly start = computed(() => startOf(this.media()));
  protected readonly description = computed(() => descriptionOf(this.media()));
  /** On AniList. Nothing while there is none, or nobody has it on a list. */
  protected readonly score = computed(() => scoreOf(this.media()));
  protected readonly popularity = computed(() => {
    const { popularity } = this.media();
    return popularity && { short: shortNumber(popularity), full: popularity.toLocaleString("en") };
  });
  protected readonly hasTrailer = computed(() => trailerIdOf(this.media()) !== undefined);
  protected readonly trailerSearch = computed(() => trailerSearch(this.media()));
  protected readonly unsupported = computed(() => unsupportedReason(this.show()));
  protected readonly isDoubtful = computed(() => needsReview(this.show()));
  protected readonly missing = computed(() =>
    missingSeason(seriesOf(this.show().match), this.show().librarySeason)
  );
  protected readonly addState = computed(() => this.addShow.stateOf(this.show()));
  protected readonly hasCover = signal(true);
  private coverFailures = 0;
  private coverTimer?: ReturnType<typeof setTimeout>;

  private readonly addButton = viewChild<string, ElementRef<HTMLElement>>("addButton", { read: ElementRef });
  private readonly inLibrary = viewChild<string, ElementRef<HTMLElement>>("inLibrary", { read: ElementRef });

  constructor() {
    const injector = inject(Injector);
    inject(DestroyRef).onDestroy(() => clearTimeout(this.coverTimer));
    // The button disappears once the show was added, and the focus with it. So
    // someone who uses a keyboard would have to start again from the top.
    effect(() => {
      if (this.addState() !== "in-library") return;
      const button = untracked(this.addButton)?.nativeElement;
      if (!button || button !== document.activeElement) return;
      afterNextRender(() => this.inLibrary()?.nativeElement.focus(), { injector });
    });
  }

  /** Add the show, after asking about its match if that is doubtful. */
  protected async add(): Promise<void> {
    if (this.addShow.problem()) return;
    if (this.isDoubtful()) await this.fix(true);
    else await this.addShow.add(this.show());
  }

  protected async fix(isAdding = false): Promise<void> {
    const fixed = await this.fixMatch.open(this.show(), isAdding);
    if (!fixed) return;
    this.corrected.emit(fixed.show);
    if (fixed.add) await this.addShow.add(fixed.show, true);
  }

  /** Browsers don't try again, and a lost connection is often back soon. */
  protected retryCover(): void {
    this.hasCover.set(false);
    const delay = COVER_RETRY_MS.at(this.coverFailures++);
    if (delay !== undefined) this.coverTimer = setTimeout(() => this.hasCover.set(true), delay);
  }
}
