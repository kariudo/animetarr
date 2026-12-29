import { Component, computed, input, model, output, signal } from "@angular/core";
import { MatIconModule } from "@angular/material/icon";

import { type MatchOption, seasonsOf, suggestedSeason } from "./match-options";
import { seasonName } from "./show-view";

/** Below this, the percentage of a search result only says that it is another show. */
const MIN_FIT = 40;

/** One series or movie to choose, with its details once it is chosen. */
@Component({
  selector: "app-match-option",
  imports: [MatIconModule],
  template: `
    @let one = option().candidate;
    <input
      type="radio"
      name="match"
      [id]="option().id"
      [checked]="isChosen()"
      [disabled]="disabled()"
      (change)="choose.emit()"
    />
    <label [for]="option().id">
      <span class="poster">
        @if (one.image && hasPoster()) {
          <img
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
            [src]="one.image"
            (error)="hasPoster.set(false)"
          />
        }
      </span>
      <span class="text">
        <span class="title">{{ one.title }}</span>
        <span class="facts">{{ facts() }}</span>
        @if (option().isCurrent || one.inLibrary) {
          <span class="facts strong">
            {{ option().isCurrent ? "Current match" : "" }}
            {{ option().isCurrent && one.inLibrary ? "·" : "" }}
            {{ one.inLibrary ? "In your library" : "" }}
          </span>
        }
      </span>
    </label>
    <a
      target="_blank"
      rel="noopener"
      [attr.aria-label]="'Open ' + one.title + ' on ' + (one.kind === 'movie' ? 'TMDB' : 'TheTVDB')"
      [href]="one.link"
      ><mat-icon svgIcon="open-in-new"
    /></a>
    @if (isChosen()) {
      <div class="details">
        @if (one.kind === "series") {
          <label class="season">
            It is
            <span class="select-box">
              <select [disabled]="disabled()" (change)="setSeason(select.value)" #select>
                @for (number of seasons(); track number) {
                  <option [value]="number" [selected]="season() === number">{{ nameOf(number) }}</option>
                }
                <option value="" [selected]="season() === null">Season not known</option>
              </select>
            </span>
          </label>
          @if (season() === null) {
            <p class="hint">{{ hint() }}</p>
          }
        }
        @if (one.reasons.length > 0) {
          <ul>
            @for (reason of one.reasons; track $index) {
              <li>{{ reason }}</li>
            }
          </ul>
        }
      </div>
    }
  `,
  styleUrl: "./match-option.scss",
  host: { "[class.chosen]": "isChosen()" },
})
export class MatchOptionView {
  readonly option = input.required<MatchOption>();
  readonly isChosen = input.required<boolean>();
  readonly disabled = input(false);
  /** Of the chosen series. Null if it is not known. */
  readonly season = model.required<number | null>();
  readonly choose = output();

  protected readonly hasPoster = signal(true);
  protected readonly nameOf = seasonName;
  protected readonly seasons = computed(() => seasonsOf(this.option().candidate));
  protected readonly facts = computed(() => {
    const { year, confidence, ...candidate } = this.option().candidate;
    const status = "status" in candidate ? candidate.status : null;
    const sure = confidence === null || confidence < MIN_FIT ? null : `fits ${Math.round(confidence)}%`;
    return [year, status, sure].filter((fact) => fact !== null).join(" · ");
  });

  /** What happens if the season is not known. One that is shown now is then not the right one. */
  protected readonly hint = computed(() => {
    const shown = suggestedSeason(this.option().candidate);
    if (shown === null) return "Animetarr keeps looking for it in this series, and uses it once it is certain.";
    const name = shown === 0 ? "the specials" : `season ${shown}`;
    return `Animetarr won't suggest ${name} again, but keeps looking for another season in this series.`;
  });

  protected setSeason(value: string): void {
    this.season.set(value === "" ? null : Number(value));
  }
}
