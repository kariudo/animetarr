import { Component, computed, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import type { Tab } from "@api";

import { Preferences } from "../core/preferences";
import { TABS } from "../season/show-list";

/** Which tabs a season has. */
@Component({
  selector: "app-shown-tabs",
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule],
  template: `
    <section aria-labelledby="tabs-heading">
      <h2 id="tabs-heading">Tabs</h2>
      <p class="intro">Turn off what you never look at. This applies to all your devices, and at least one tab stays.</p>
      @switch (preferences.state()) {
        @case ("loading") {
          <mat-progress-bar mode="indeterminate" aria-label="Loading the tabs" />
        }
        @case ("unknown") {
          <div class="banner warn" role="alert">
            <mat-icon svgIcon="cloud-off" aria-hidden="true" />
            <p>Which tabs you have turned off could not be loaded.</p>
            <button mat-button type="button" (click)="preferences.load()">Try again</button>
          </div>
        }
        @default {
          <div class="tabs" role="group" aria-labelledby="tabs-heading">
            @for (tab of tabs; track tab.key) {
              @let isOn = !hidden().includes(tab.key);
              <mat-slide-toggle
                disabledInteractive
                [checked]="isOn"
                [disabled]="isOn && isLast()"
                (change)="show(tab.key, $event.checked)"
                >{{ tab.name }}</mat-slide-toggle
              >
            }
          </div>
        }
      }
    </section>
  `,
  styleUrls: ["./section.scss", "./shown-tabs.scss"],
})
export class ShownTabs {
  protected readonly preferences = inject(Preferences);
  protected readonly tabs = TABS;
  protected readonly hidden = computed(() => this.preferences.saved().hiddenTabs);
  protected readonly isLast = computed(() => this.hidden().length === TABS.length - 1);

  constructor() {
    void this.preferences.load();
  }

  protected show(tab: Tab, isShown: boolean): void {
    const isHidden = (key: Tab) => (key === tab ? !isShown : this.hidden().includes(key));
    this.preferences.change({ hiddenTabs: TABS.map(({ key }) => key).filter(isHidden) });
  }
}
