import { Component, computed, inject, input } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";

import { nameOf } from "../season/heading";
import type { ListedShow } from "../season/show-view";
import { Blocking } from "./blocking";

/** Says with what a show is blocked, and offers to take that back. */
@Component({
  selector: "app-block-note",
  imports: [MatIconModule],
  template: `
    @if (show().blockedBy; as by) {
      <p><mat-icon svgIcon="block" aria-hidden="true" />Blocked with <strong>{{ by.name }}</strong>. {{ reason() }}</p>
      <div class="actions">
        <button
          type="button"
          [attr.aria-disabled]="blocking.isSaving(by.id)"
          [attr.aria-label]="'Show this one anyway: ' + name()"
          (click)="blocking.except(show().media.id, name(), by)"
        >
          Show this one anyway
        </button>
        <button type="button" [attr.aria-disabled]="blocking.isSaving(by.id)" (click)="blocking.remove(by)">
          Unblock {{ by.name }}
        </button>
      </div>
    }
  `,
  styleUrls: ["../season/match-note.scss", "./block-note.scss"],
})
export class BlockNote {
  protected readonly blocking = inject(Blocking);
  readonly show = input.required<ListedShow>();
  protected readonly name = computed(() => nameOf(this.show()));
  /** The show that the entry starts from needs no other reason. */
  protected readonly reason = computed(() => {
    const { blockedBy: by, media } = this.show();
    return by && by.id !== media.id ? by.reason : "";
  });
}
