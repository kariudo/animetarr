import { Component, computed, inject, input, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";
import type { ShowResult } from "@api";

import { AddShow } from "./add-show";
import { ClampedText } from "./clamped-text";
import { MatchNote } from "./match-note";
import { descriptionOf, factsOf, startOf, titleOf, trailerLinkOf } from "./show-view";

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
  protected readonly facts = computed(() => factsOf(this.media()));
  protected readonly start = computed(() => startOf(this.media()));
  protected readonly description = computed(() => descriptionOf(this.media()));
  protected readonly trailerLink = computed(() => trailerLinkOf(this.media()));
  protected readonly isDoubtful = computed(() => this.show().match.status !== "matched");
  protected readonly addState = computed(() => this.addShow.stateOf(this.show()));
  protected readonly hasCover = signal(true);
}
