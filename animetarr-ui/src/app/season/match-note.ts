import { Component, computed, ElementRef, inject, input, model, output, viewChild } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";

import { AcceptMatch, guessOf } from "./accept-match";
import { nameOf } from "./heading";
import { type ListedShow, noteOn } from "./show-view";

let nextId = 0;

/**
 * The footer of a card whose match isn't certain: what is known of it, and
 * what can be done about it. A guess also has its reasons, which open below.
 */
@Component({
  selector: "app-match-note",
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  template: `
    @let content = note();
    <div class="row">
      <mat-icon [svgIcon]="content.icon ?? 'help'" aria-hidden="true" />
      <div class="text">
        <p class="what" [class.cut]="guess() && !isOpen()">
          <span class="label" [class.alone]="!content.link">{{ content.label }}</span>
          @if (content.link; as link) {
            &ngsp;<a target="_blank" rel="noopener" [href]="link.url" [title]="link.title + ' on ' + link.site"
              >{{ link.title }}<span class="cdk-visually-hidden"> on {{ link.site }}</span></a
            >@if (link.season) {<span class="season">, {{ link.season }}</span>}
          }
        </p>
        @if (!guess() && content.reasons[0]; as reason) {
          <p>{{ reason }}</p>
        }
      </div>
      @if (guess()) {
        <button
          class="sure"
          type="button"
          [attr.aria-expanded]="isOpen()"
          [attr.aria-controls]="isOpen() ? id : null"
          (click)="isOpen.set(!isOpen())"
        >
          {{ content.confidence }}% sure<span class="cdk-visually-hidden">
            that {{ title() }} is {{ guessName() }}</span
          ><mat-icon svgIcon="chevron-right" aria-hidden="true" />
        </button>
      }
      <div class="actions">
        @if (guess()) {
          <button
            #acceptButton
            class="accept"
            matButton="filled"
            type="button"
            disabledInteractive
            [matTooltip]="hint()"
            [disabled]="isSaving()"
            [attr.aria-label]="'Accept ' + guessName() + ', for ' + title()"
            (keydown.enter)="skipRepeated($event)"
            (click)="accept($event)"
          >
            Accept
          </button>
        }
        <button matButton="outlined" type="button" (click)="fix.emit()">
          Fix match<span class="cdk-visually-hidden"> of {{ title() }}</span>
        </button>
      </div>
    </div>
    @if (guess() && isOpen()) {
      <ul [id]="id">
        @for (reason of content.reasons; track $index) {
          <li>{{ reason }}</li>
        }
      </ul>
    }
  `,
  styleUrl: "./match-note.scss",
  host: { role: "group", "[attr.aria-label]": "'Match of ' + title()", "[class]": "note().tone" },
})
export class MatchNote {
  readonly show = input.required<ListedShow>();
  /** Whether the reasons are shown. */
  readonly isOpen = model(false);
  readonly fix = output();

  private readonly acceptMatch = inject(AcceptMatch);
  private readonly acceptButton = viewChild<string, ElementRef<HTMLElement>>("acceptButton", { read: ElementRef });
  protected readonly guess = computed(() => guessOf(this.show()));
  protected readonly isSaving = computed(() => this.acceptMatch.isSaving(this.show()));

  protected readonly id = `match-reasons-${nextId++}`;
  protected readonly note = computed(() => noteOn(this.show()));
  protected readonly title = computed(() => nameOf(this.show()));
  protected readonly hint = computed(() => {
    const guess = this.guess();
    return guess?.kind === "series" && guess.season === null
      ? "The series is right. Animetarr keeps looking for the season. This adds nothing yet."
      : "The match is right. This adds nothing yet.";
  });
  /** Such as "Frieren, season 2" or "Your Name., a movie". */
  protected readonly guessName = computed(() => {
    const { link } = this.note();
    return `${link?.title ?? ""}, ${link?.season || "a movie"}`;
  });

  /**
   * To accept it.
   *
   * @param isMoving From another card, so make sure that all of it can be seen.
   */
  focus(isMoving = false): void {
    const button = this.acceptButton()?.nativeElement;
    // Nothing should move under a pointer.
    button?.focus({ preventScroll: true });
    if (isMoving) button?.scrollIntoView({ block: "center" });
  }

  protected accept({ detail }: MouseEvent): void {
    // The number of clicks, so none if a key was pressed.
    void this.acceptMatch.accept(this.show(), detail === 0);
  }

  /** A key that is held down would go on with the next show. */
  protected skipRepeated(event: Event): void {
    if (event instanceof KeyboardEvent && event.repeat) event.preventDefault();
  }
}
