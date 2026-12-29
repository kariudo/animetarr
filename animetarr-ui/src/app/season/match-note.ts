import { Component, computed, ElementRef, inject, input, linkedSignal, output, viewChild } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";

import { AcceptMatch, guessOf } from "./accept-match";
import { nameOf } from "./heading";
import { type ListedShow, noteOn } from "./show-view";

let nextId = 0;

/**
 * Says what is known of a match that isn't certain. A guess is one line, which
 * opens a panel with what helps to decide. Without a guess there is little to
 * say, so all of it is there at once.
 */
@Component({
  selector: "app-match-note",
  imports: [MatButtonModule, MatIconModule],
  template: `
    @let content = note();
    <div class="box" [class]="content.tone" [class.bare]="!content.link">
      <div class="head">
        <mat-icon [svgIcon]="content.icon ?? 'help'" aria-hidden="true" />
        @if (guess()) {
          @if (isOpen()) {
            <p class="what">Is it this {{ kind() }}?</p>
          } @else {
            <p class="what">
              <span class="label">{{ content.label }}</span>&ngsp;
              <span class="title" [title]="content.link?.title">{{ content.link?.title }}</span>
            </p>
            @if (content.link?.season; as season) {
              <p class="season">{{ season }}</p>
            }
          }
          <button
            #toggle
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
        } @else {
          <p class="what label">{{ content.label }}</p>
        }
      </div>
      @if (isOpen() || !guess()) {
        <div class="body" [id]="id">
          @if (content.link; as link) {
            <p>
              <a target="_blank" rel="noopener" [href]="link.url" [title]="link.site"
                >{{ link.title }}<span class="cdk-visually-hidden"> on {{ link.site }}</span></a
              >{{ link.season ? ", " + link.season : "" }}
            </p>
          }
          @if (content.reasons.length === 1) {
            <p class="reason">{{ content.reasons[0] }}</p>
          } @else if (content.reasons.length > 1) {
            <ul>
              @for (reason of content.reasons; track $index) {
                <li>{{ reason }}</li>
              }
            </ul>
          }
          <div class="actions">
            @if (guess()) {
              <button
                #acceptButton
                class="accept"
                matButton="filled"
                type="button"
                disabledInteractive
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
      }
    </div>
  `,
  styleUrl: "./match-note.scss",
})
export class MatchNote {
  readonly show = input.required<ListedShow>();
  /** Whether the user goes through several, so that the panel is open from the start. */
  readonly isReviewing = input(false);
  readonly fix = output();

  private readonly acceptMatch = inject(AcceptMatch);
  private readonly toggle = viewChild<ElementRef<HTMLElement>>("toggle");
  private readonly acceptButton = viewChild<string, ElementRef<HTMLElement>>("acceptButton", { read: ElementRef });
  protected readonly guess = computed(() => guessOf(this.show()));
  protected readonly isSaving = computed(() => this.acceptMatch.isSaving(this.show()));

  protected readonly id = `match-panel-${nextId++}`;
  protected readonly isOpen = linkedSignal(() => this.isReviewing());
  protected readonly note = computed(() => noteOn(this.show()));
  protected readonly title = computed(() => nameOf(this.show()));
  protected readonly kind = computed(() => this.guess()?.kind ?? "series");
  /** Such as "Frieren, season 2" or "Your Name., a movie". */
  protected readonly guessName = computed(() => {
    const { link } = this.note();
    return `${link?.title ?? ""}, ${link?.season || "a movie"}`;
  });

  /**
   * To accept it, or to open what has that.
   *
   * @param isMoving From another card, so make sure that all of it can be seen.
   */
  focus(isMoving = false): void {
    const button = (this.acceptButton() ?? this.toggle())?.nativeElement;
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
