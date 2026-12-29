import { Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";

import { LINKS } from "../core/links";
import { Preferences } from "../core/preferences";

/** Turns the suggestions on and off. */
@Component({
  selector: "app-suggestion-setting",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule],
  template: `
    <section aria-labelledby="suggestions-setting">
      <h2 id="suggestions-setting">Suggestions</h2>
      <p id="suggestions-about" class="intro">
        See which shows of a season are like those in Sonarr and Radarr. That only tells what was added, not what you liked.
        The first time takes a few minutes, in which AniList is asked about the anime you have. It is only sent their AniList ids.
        <a target="_blank" rel="noopener" [href]="links.suggestions">How suggestions work</a>
      </p>
      @switch (preferences.state()) {
        @case ("loading") {
          <mat-progress-bar mode="indeterminate" aria-label="Loading whether suggestions are on" />
        }
        @case ("unknown") {
          <div class="banner warn" role="alert">
            <mat-icon svgIcon="cloud-off" aria-hidden="true" />
            <p>Whether suggestions are on could not be loaded.</p>
            <button mat-button type="button" (click)="preferences.load()">Try again</button>
          </div>
        }
        @default {
          <mat-slide-toggle
            aria-describedby="suggestions-about"
            [checked]="preferences.saved().suggestions"
            (change)="preferences.change({ suggestions: $event.checked })"
          >
            Suggest shows
          </mat-slide-toggle>
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      margin-bottom: 40px;
    }
  `,
  styleUrl: "./section.scss",
})
export class SuggestionSetting {
  protected readonly preferences = inject(Preferences);
  protected readonly links = LINKS;

  constructor() {
    void this.preferences.load();
  }
}
