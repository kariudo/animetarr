import {
  afterRenderEffect,
  Component,
  DestroyRef,
  type ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from "@angular/core";

/** Text that is cut off after some lines, with a button to read the rest. */
@Component({
  selector: "app-clamped-text",
  template: `
    <p #paragraph [class.clamped]="!isOpen()" [style.--lines]="lines()">{{ text() }}</p>
    @if (isCut() || isOpen()) {
      <button type="button" [attr.aria-expanded]="isOpen()" (click)="isOpen.set(!isOpen())">
        {{ isOpen() ? "Less" : "More" }}<span class="cdk-visually-hidden"> about {{ subject() }}</span>
      </button>
    }
  `,
  styles: `
    p {
      margin: 0;
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
    .clamped {
      white-space: normal;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: var(--lines);
      line-clamp: var(--lines);
      overflow: hidden;
    }
    button {
      min-height: 24px;
      padding: 0 8px 0 0;
      border: 0;
      border-radius: 4px;
      font: inherit;
      font-weight: 600;
      color: var(--mat-sys-primary);
      background: none;
      cursor: pointer;
    }
    @media (pointer: coarse) {
      button {
        min-width: 40px;
        min-height: 40px;
      }
    }
    button:hover {
      text-decoration: underline;
    }
  `,
})
export class ClampedText {
  readonly text = input.required<string>();
  /** What the text is about, for screen readers. */
  readonly subject = input.required<string>();
  readonly lines = input(4);

  protected readonly isOpen = signal(false);
  protected readonly isCut = signal(false);
  private readonly paragraph = viewChild.required<ElementRef<HTMLElement>>("paragraph");

  constructor() {
    const measure = () => {
      const { scrollHeight, clientHeight } = this.paragraph().nativeElement;
      if (!this.isOpen()) this.isCut.set(scrollHeight > clientHeight + 1);
    };
    afterRenderEffect(() => {
      this.text();
      this.lines();
      this.isOpen();
      measure();
    });
    // The width of a card, and so the number of lines, changes with the window.
    const observer = new ResizeObserver(measure);
    afterRenderEffect(() => observer.observe(this.paragraph().nativeElement));
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }
}
