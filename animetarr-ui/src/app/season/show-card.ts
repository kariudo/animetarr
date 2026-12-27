import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { ShowResult } from "@api";

import { AddShow } from "./add-show";
import { ClampedText } from "./clamped-text";
import { MatchNote } from "./match-note";
import {
  categoryLabel,
  descriptionOf,
  factsOf,
  startOf,
  titleOf,
  trailerLinkOf,
  unsupportedReason,
} from "./show-view";

@Component({
  selector: "app-show-card",
  imports: [ClampedText, MatButtonModule, MatchNote, MatIconModule, MatTooltipModule],
  templateUrl: "./show-card.html",
  styleUrl: "./show-card.scss",
})
export class ShowCard {
  protected readonly addShow = inject(AddShow);

  readonly show = input.required<ShowResult>();

  protected readonly media = computed(() => this.show().media);
  protected readonly title = computed(() => titleOf(this.media()));
  protected readonly category = computed(() => categoryLabel(this.media()));
  protected readonly facts = computed(() => factsOf(this.media()));
  protected readonly start = computed(() => startOf(this.media()));
  protected readonly description = computed(() => descriptionOf(this.media()));
  protected readonly trailerLink = computed(() => trailerLinkOf(this.media()));
  protected readonly unsupported = computed(() => unsupportedReason(this.show()));
  protected readonly isDoubtful = computed(
    () => this.show().match.status !== "matched" && !this.unsupported()
  );
  protected readonly addState = computed(() => this.addShow.stateOf(this.show()));
  protected readonly hasCover = signal(true);

  private readonly addButton = viewChild<string, ElementRef<HTMLElement>>("addButton", { read: ElementRef });
  private readonly inLibrary = viewChild<string, ElementRef<HTMLElement>>("inLibrary", { read: ElementRef });

  constructor() {
    const injector = inject(Injector);
    // The button disappears once the show was added, and the focus with it. So
    // someone who uses a keyboard would have to start again from the top.
    effect(() => {
      if (this.addState() !== "in-library") return;
      const button = untracked(this.addButton)?.nativeElement;
      if (!button || button !== document.activeElement) return;
      afterNextRender(() => this.inLibrary()?.nativeElement.focus(), { injector });
    });
  }
}
