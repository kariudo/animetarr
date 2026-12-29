import { A11yModule } from "@angular/cdk/a11y";
import { type ConnectedPosition, OverlayModule } from "@angular/cdk/overlay";
import { Component, computed, ElementRef, input, output, signal, viewChild } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";

import { isCertain, nameOf, seasonTextOf } from "./heading";
import { type ListedShow, matchLinkOf, titleOf } from "./show-view";

/** Below the button, or above it if there is no room. */
const POSITIONS: ConnectedPosition[] = [
  { originX: "end", originY: "bottom", overlayX: "end", overlayY: "top" },
  { originX: "end", originY: "top", overlayX: "end", overlayY: "bottom" },
];

let nextId = 0;

/** What can be done about a show, and what is behind a certain match, which the card itself doesn't mention. */
@Component({
  selector: "app-match-menu",
  imports: [A11yModule, MatButtonModule, MatIconModule, MatTooltipModule, OverlayModule],
  template: `
    <button
      #trigger
      cdkOverlayOrigin
      #origin="cdkOverlayOrigin"
      mat-icon-button
      type="button"
      matTooltip="Options"
      aria-haspopup="dialog"
      [attr.aria-expanded]="isOpen()"
      [attr.aria-label]="'Options for ' + name()"
      (click)="isOpen.set(true)"
    >
      <mat-icon svgIcon="more" />
    </button>
    <ng-template
      cdkConnectedOverlay
      cdkConnectedOverlayHasBackdrop
      cdkConnectedOverlayBackdropClass="cdk-overlay-transparent-backdrop"
      cdkConnectedOverlayPush
      [cdkConnectedOverlayViewportMargin]="8"
      [cdkConnectedOverlayPositions]="positions"
      [cdkConnectedOverlayOrigin]="origin"
      [cdkConnectedOverlayOpen]="isOpen()"
      (backdropClick)="isOpen.set(false)"
      (detach)="isOpen.set(false)"
    >
      <div
        class="panel"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        cdkTrapFocus
        cdkTrapFocusAutoCapture
        [attr.aria-labelledby]="id"
      >
        <h3 class="cdk-visually-hidden" [id]="id">{{ name() }}</h3>
        <dl>
          <dt>AniList</dt>
          <dd>
            {{ anilist().main }}
            @if (anilist().original; as original) {
              <span class="more" lang="ja-Latn">{{ original }}</span>
            }
          </dd>
          @if (isCertain() && link(); as link) {
            <dt>{{ link.site }}</dt>
            <dd>
              <a target="_blank" rel="noopener" [href]="link.url"
                >{{ link.title }}<span class="cdk-visually-hidden"> on {{ link.site }}</span></a
              >{{ link.season ? ", " + link.season : "" }}
            </dd>
          }
          @if (isCertain()) {
            <dt>Match</dt>
            <dd>
              {{ certainty() }}
              @if (reasons().length > 0) {
                <ul>
                  @for (reason of reasons(); track $index) {
                    <li>{{ reason }}</li>
                  }
                </ul>
              }
            </dd>
          }
        </dl>
        <div class="actions">
          @if (seasonText(); as season) {
            <button mat-button type="button" aria-haspopup="dialog" (click)="isOpen.set(false); about.emit()">
              <mat-icon svgIcon="info" />{{ season.label }}
            </button>
          }
          <button mat-button type="button" (click)="isOpen.set(false); fix.emit()">
            <mat-icon svgIcon="edit" />{{ isCertain() ? "Change match" : "Fix match" }}
          </button>
          @if (show().suggestion; as suggestion) {
            <button mat-button type="button" (click)="isOpen.set(false); dismiss.emit(!suggestion.isDismissed)">
              <mat-icon [svgIcon]="suggestion.isDismissed ? 'refresh' : 'close'" />
              {{ suggestion.isDismissed ? "Suggest it again" : "Not for me, don't suggest it" }}
            </button>
          }
          @if (show().match.status !== "hidden") {
            <button mat-button type="button" (click)="isOpen.set(false); hide.emit()">
              <mat-icon svgIcon="visibility-off" />Hide this show
            </button>
          }
          <button mat-button type="button" aria-haspopup="dialog" (click)="isOpen.set(false); block.emit()">
            <mat-icon svgIcon="block" />Never show this franchise
          </button>
          @if (isInSonarr()) {
            <button
              mat-button
              type="button"
              aria-haspopup="dialog"
              disabledInteractive
              [disabled]="removalProblem() !== ''"
              [matTooltip]="removalProblem()"
              (click)="askToRemove()"
            >
              <mat-icon svgIcon="delete" />Remove from Sonarr…
            </button>
          }
        </div>
      </div>
    </ng-template>
  `,
  styleUrl: "./match-menu.scss",
})
export class MatchMenu {
  readonly show = input.required<ListedShow>();
  /** Whether Sonarr has the series of the show. */
  readonly isInSonarr = input(false);
  /** Why the series can't be removed now, or empty. */
  readonly removalProblem = input("");
  readonly fix = output();
  readonly hide = output();
  readonly block = output();
  /** The user said that it is not to be suggested, or that it is again. */
  readonly dismiss = output<boolean>();
  /** To remove the whole series from Sonarr. */
  readonly remove = output();
  /** To read what AniList says about the season. */
  readonly about = output();

  private readonly trigger = viewChild.required<string, ElementRef<HTMLElement>>("trigger", { read: ElementRef });
  protected readonly positions = POSITIONS;
  protected readonly id = `match-menu-${nextId++}`;
  protected readonly isOpen = signal(false);
  /** Otherwise, the card itself has a note on the match. */
  protected readonly isCertain = computed(() => isCertain(this.show()));
  protected readonly name = computed(() => nameOf(this.show()));
  protected readonly anilist = computed(() => titleOf(this.show().media));
  protected readonly seasonText = computed(() => {
    const text = seasonTextOf(this.show());
    return text?.isRetelling ? undefined : text;
  });
  protected readonly link = computed(() => matchLinkOf(this.show().match));
  private readonly isChosen = computed(() => {
    const { match } = this.show();
    return match.status !== "error" && match.method === "override";
  });
  protected readonly certainty = computed(() => {
    const { match } = this.show();
    if (this.isChosen()) return match.status === "matched" ? (match.reasons.at(0) ?? "You chose it.") : "";
    return match.status === "matched" ? `${Math.round(match.confidence)}% sure` : "";
  });
  protected readonly reasons = computed(() => {
    const { match } = this.show();
    if (match.status !== "matched") return [];
    return this.isChosen() ? match.reasons.slice(1) : match.reasons;
  });

  protected askToRemove(): void {
    // The button can still be pressed, to tell why it does nothing.
    if (this.removalProblem()) return;
    this.isOpen.set(false);
    this.remove.emit();
  }

  focus(): void {
    // Nothing should move under a pointer.
    this.trigger().nativeElement.focus({ preventScroll: true });
  }
}
