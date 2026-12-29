import {
  afterNextRender,
  Component,
  computed,
  DOCUMENT,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import type { CorrectedShow } from "@api";

import { AcceptMatch } from "./accept-match";
import { Browse } from "./browse";
import { nameOf } from "./heading";
import { SeasonStore } from "./season-store";
import { ShowCard } from "./show-card";
import { fitOf, type ListedShow } from "./show-view";
import { SuggestionQueue } from "./suggestion-queue";
import { SuggestionStatus } from "./suggestion-status";

/** How long a second click can still belong to the first one. */
const DOUBLE_MS = 500;

/** One suggestion after the other, to add it, or to say that it is not wanted. */
@Component({
  selector: "app-suggestion-review",
  imports: [MatButtonModule, MatIconModule, MatSlideToggleModule, ShowCard, SuggestionStatus],
  templateUrl: "./suggestion-review.html",
  styleUrl: "./suggestion-review.scss",
  host: {
    role: "region",
    "aria-labelledby": "suggestions-heading",
    "[class.settling]": "isSettling() || acceptMatch.isSettling()",
    "(keydown)": "onKey($event)",
  },
})
export class SuggestionReview {
  /** Accepting a match makes the card lower, so the buttons below it move up. */
  protected readonly acceptMatch = inject(AcceptMatch);
  protected readonly browse = inject(Browse);
  protected readonly queue = inject(SuggestionQueue);
  private readonly store = inject(SeasonStore);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  /** Such as "Fall 2026". */
  readonly season = input.required<string>();
  readonly corrected = output<CorrectedShow>();
  readonly block = output<ListedShow>();

  private readonly heading = viewChild.required<ElementRef<HTMLElement>>("heading");
  private readonly card = viewChild(ShowCard);

  protected readonly isNewOnly = computed(() => this.browse.options().queue === "new");
  protected readonly isReady = computed(() => this.store.suggestions()?.status === "ready");
  protected readonly isPreparing = computed(() => this.store.suggestions()?.status === "preparing");
  protected readonly announcement = computed(() => {
    const current = this.queue.current();
    if (!current) return this.queue.hasStarted() ? "That was all." : "";
    const reason = fitOf(current) ? `${current.suggestion?.reasons[0] ?? ""}.` : "";
    return `${this.queue.position()} of ${this.queue.total()}: ${nameOf(current)}. ${reason}`;
  });

  /** The rest of a double click must not hit what the next show has in the same place, such as "Add". */
  protected readonly isSettling = signal(false);
  private pressedAt = -Infinity;

  constructor() {
    const id = computed(() => this.queue.current()?.media.id);
    effect((onCleanup) => {
      id();
      this.isSettling.set(true);
      const timer = setTimeout(() => this.isSettling.set(false), DOUBLE_MS);
      onCleanup(() => clearTimeout(timer));
      this.regainFocus();
    });
    // For the keys, which only work in here.
    afterNextRender(() => this.heading().nativeElement.focus({ preventScroll: true }));
  }

  /** What had it is gone, such as a button of the last card. */
  regainFocus(): void {
    afterNextRender(
      () => {
        const { activeElement, body } = this.document;
        if (activeElement && activeElement !== body) return;
        const card = this.card();
        if (card) card.focus();
        else this.heading().nativeElement.focus({ preventScroll: true });
      },
      { injector: this.injector }
    );
  }

  /** For the buttons. Does nothing for the rest of a double click. */
  protected press({ detail }: MouseEvent, move: "skip" | "dismiss" | "goBack"): void {
    // The number of clicks, so none if a key was pressed.
    const isTooSoon = performance.now() - this.pressedAt < DOUBLE_MS;
    if (detail > 0 && isTooSoon) return;
    this.pressedAt = performance.now();
    this.queue[move]();
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.repeat) {
      // A key that is held down must not go on with the next show.
      if (event.key === "Enter" || event.key === " ") event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    switch (event.key.toLowerCase()) {
      case "arrowright":
        this.queue.skip();
        break;
      case "arrowleft":
        this.queue.goBack();
        break;
      case "n":
        if (!this.queue.isAdded()) this.queue.dismiss();
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
