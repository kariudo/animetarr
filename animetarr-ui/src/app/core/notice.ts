import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import {
  MAT_SNACK_BAR_DATA,
  MatSnackBarAction,
  MatSnackBarActions,
  MatSnackBarLabel,
  MatSnackBarRef,
} from "@angular/material/snack-bar";

export interface NoticeData {
  message: string;
  /** What the button says that does something about it. */
  action: string;
  /** Dismiss it without doing that. */
  decline: () => void;
}

/** A notice with something to do, and a way to dismiss it. */
@Component({
  selector: "app-notice",
  imports: [MatButtonModule, MatIconModule, MatSnackBarAction, MatSnackBarActions, MatSnackBarLabel],
  template: `
    <span matSnackBarLabel>{{ data.message }}</span>
    <span matSnackBarActions>
      <button mat-button matSnackBarAction type="button" (click)="notice.dismissWithAction()">
        {{ data.action }}
      </button>
      <button mat-icon-button class="dismiss" type="button" aria-label="Dismiss" (click)="data.decline()">
        <mat-icon svgIcon="close" />
      </button>
    </span>
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
    }
    [matSnackBarLabel] {
      flex: 1 1 14em;
    }
    .dismiss {
      color: inherit;
    }
  `,
})
export class Notice {
  protected readonly data = inject<NoticeData>(MAT_SNACK_BAR_DATA);
  protected readonly notice = inject<MatSnackBarRef<Notice>>(MatSnackBarRef);
}
