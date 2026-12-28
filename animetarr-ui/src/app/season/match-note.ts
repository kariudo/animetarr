import { Component, computed, input, output, signal } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";

import { type ListedShow, noteOn, titleOf } from "./show-view";

let nextId = 0;

/** Says what a show is matched to, how sure that is and why. */
@Component({
  selector: "app-match-note",
  imports: [MatIconModule],
  template: `
    @let content = note();
    <p [class]="content.tone">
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
      <button type="button" (click)="fix.emit()">
        Fix match<span class="cdk-visually-hidden"> of {{ title() }}</span>
      </button>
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

  protected readonly id = `match-reasons-${nextId++}`;
  protected readonly isOpen = signal(false);
  protected readonly note = computed(() => noteOn(this.show()));
  protected readonly title = computed(() => titleOf(this.show().media).main);
}
