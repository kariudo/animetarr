import { Component, computed, input, output } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";

import {
  FIRST_YEAR,
  lastYear,
  neighbour,
  parseSeason,
  type Season,
  SEASON_NAMES,
  seasonLabel,
} from "../core/season";

@Component({
  selector: "app-season-picker",
  imports: [MatButtonModule, MatIconModule],
  template: `
    <button
      mat-icon-button
      type="button"
      disabledInteractive
      [disabled]="!previous()"
      [attr.aria-label]="label('Previous season', previous())"
      (click)="go(previous())"
    >
      <mat-icon svgIcon="chevron-left" />
    </button>
    <select #name aria-label="Season" (change)="choose(year.value, name.value)">
      @for (item of names; track item) {
        <option [value]="item" [selected]="item === season().name">{{ titles[item] }}</option>
      }
    </select>
    <select #year aria-label="Year" (change)="choose(year.value, name.value)">
      @for (item of years(); track item) {
        <option [value]="item" [selected]="item === season().year">{{ item }}</option>
      }
    </select>
    <button
      mat-icon-button
      type="button"
      disabledInteractive
      [disabled]="!next()"
      [attr.aria-label]="label('Next season', next())"
      (click)="go(next())"
    >
      <mat-icon svgIcon="chevron-right" />
    </button>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    select {
      height: 40px;
      padding: 0 14px;
      border: 1px solid var(--app-line);
      border-radius: 20px;
      font: inherit;
      font-weight: 600;
      color: var(--mat-sys-on-surface);
      background: var(--app-card);
      cursor: pointer;
    }
    select:hover {
      border-color: var(--mat-sys-outline);
    }
    option {
      background: var(--mat-sys-surface);
    }
  `,
})
export class SeasonPicker {
  readonly season = input.required<Season>();
  readonly seasonChange = output<Season>();

  protected readonly names = SEASON_NAMES;
  protected readonly titles = { winter: "Winter", spring: "Spring", summer: "Summer", fall: "Fall" };
  protected readonly years = computed(() => {
    const last = lastYear();
    return Array.from({ length: last - FIRST_YEAR + 1 }, (_, index) => last - index);
  });
  protected readonly previous = computed(() => neighbour(this.season(), -1));
  protected readonly next = computed(() => neighbour(this.season(), 1));

  protected label(name: string, season: Season | undefined): string {
    return season ? `${name}: ${seasonLabel(season)}` : name;
  }

  protected go(season: Season | undefined): void {
    if (season) this.seasonChange.emit(season);
  }

  protected choose(year: string, name: string): void {
    this.go(parseSeason(year, name));
  }
}
