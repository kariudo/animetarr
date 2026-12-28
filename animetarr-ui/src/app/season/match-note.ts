import { Component, computed, ElementRef, inject, input, output, signal, viewChild } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";

import { AcceptMatch, guessOf } from "./accept-match";
import { type ListedShow, needsReview, noteOn, titleOf } from "./show-view";

let nextId = 0;

/** Says what a show is matched to, how sure that is and why. */
@Component({
  selector: "app-match-note",
  imports: [MatIconModule, MatTooltipModule],
  template: `
    @let content = note();
    <p [class]="content.tone" [class.certain]="isCertain()">
      @if (content.icon; as icon) {
        <mat-icon [svgIcon]="icon" aria-hidden="true" />
      }
      <span class="label">{{ content.label }}</span>&ngsp;
      @if (content.link; as link) {
        <a target="_blank" rel="noopener" [href]="link.url" [title]="link.site"
          >{{ link.title }}<span class="cdk-visually-hidden"> on {{ link.site }}</span></a
        >{{ link.season ? ", " + link.season : "" }}&ngsp;
      }
      @if (content.confidence !== undefined) {
        <span class="confidence">{{ content.confidence }}% sure</span>
      }
    </p>
    @if (content.tone === "error") {
      <p>{{ content.reasons[0] }}</p>
    }
    <div class="actions">
      @if (content.tone !== "error" && content.reasons.length > 0) {
        <button
          type="button"
          [attr.aria-expanded]="isOpen()"
          [attr.aria-controls]="id"
          (click)="isOpen.set(!isOpen())"
        >
          {{ isOpen() ? "Hide the reasons" : "Why?"
          }}<span class="cdk-visually-hidden"> {{ title() }}</span>
        </button>
      }
      @if (guess()) {
        <button
          #acceptButton
          class="accept"
          type="button"
          [attr.aria-label]="'Accept ' + content.link?.title + ', ' + (content.link?.season || 'a movie') + ', for ' + title()"
          [attr.aria-disabled]="isSaving()"
          (keydown.enter)="skipRepeated($event)"
          (click)="accept($event)"
        >
          Accept
        </button>
      }
      @if (isCertain()) {
        <button
          #editButton
          class="edit"
          type="button"
          matTooltip="Fix match"
          [attr.aria-label]="'Fix match of ' + title()"
          (click)="fix.emit()"
        >
          <mat-icon svgIcon="edit" />
        </button>
      } @else {
        <button type="button" (click)="fix.emit()">
          Fix match<span class="cdk-visually-hidden"> of {{ title() }}</span>
        </button>
      }
    </div>
    <ul [id]="id" [hidden]="!isOpen()">
      @for (reason of content.reasons; track $index) {
        <li>{{ reason }}</li>
      }
    </ul>
  `,
  styleUrl: "./match-note.scss",
})
export class MatchNote {
  readonly show = input.required<ListedShow>();
  readonly fix = output();

  private readonly acceptMatch = inject(AcceptMatch);
  private readonly acceptButton = viewChild<ElementRef<HTMLElement>>("acceptButton");
  private readonly editButton = viewChild<ElementRef<HTMLElement>>("editButton");
  readonly guess = computed(() => guessOf(this.show()));
  protected readonly isSaving = computed(() => this.acceptMatch.isSaving(this.show()));

  protected readonly id = `match-reasons-${nextId++}`;
  protected readonly isOpen = signal(false);
  protected readonly note = computed(() => noteOn(this.show()));
  /** Then there is nothing to do, so it is not in the way. */
  protected readonly isCertain = computed(
    () => this.show().match.status === "matched" && !needsReview(this.show())
  );
  protected readonly title = computed(() => titleOf(this.show().media).main);

  /**
   * The button for what can be done about the match now.
   *
   * @param isMoving It is another card, so make sure that all of it can be seen.
   */
  focus(isMoving = false): void {
    const button = (this.acceptButton() ?? this.editButton())?.nativeElement;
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
