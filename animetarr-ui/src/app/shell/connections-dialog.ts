import { Component, computed, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import type { ServiceState } from "@api";

import { Connections, isBroken, SERVICES } from "../core/connections";

const STATES: Record<ServiceState, string> = {
  connected: "Connected",
  unreachable: "Can't be reached",
  "wrong-api-key": "Wrong API key",
  misconfigured: "Wrong settings",
  "not-configured": "Not set up",
  "not-checked": "Not needed recently",
};

const PURPOSES = {
  sonarr: "Downloads the shows that you add",
  radarr: "Downloads the movies that you add",
  tvdb: "Has the series that shows are matched to",
  anilist: "Lists the shows of each season",
};

@Component({
  selector: "app-connections-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>Connections</h2>
    <mat-dialog-content>
      @if (connections.error(); as message) {
        <p class="error" role="alert">The connections could not be checked. {{ message }}</p>
      }
      <ul [attr.aria-busy]="connections.isChecking()">
        @for (service of services(); track service.name) {
          <li [class.problem]="service.isBroken" [class.fine]="service.state === 'connected'">
            <mat-icon [svgIcon]="service.icon" aria-hidden="true" />
            <div>
              <h3>{{ service.name }}&ngsp;<span class="state">{{ service.label }}</span></h3>
              <p class="purpose">
                {{ service.purpose }}{{ service.version ? " · Version " + service.version : "" }}
              </p>
              @if (service.reason) {
                <p class="reason">{{ service.reason }}</p>
              }
              @if (service.time) {
                <p class="purpose">{{ service.isDirect ? "Checked at" : "Last used at" }} {{ service.time }}</p>
              }
            </div>
          </li>
        } @empty {
          @if (!connections.error()) {
            <li>Checking…</li>
          }
        }
      </ul>
      <p class="cdk-visually-hidden" role="status">{{ announcement() }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button
        mat-button
        type="button"
        disabledInteractive
        [disabled]="connections.isChecking()"
        (click)="connections.load(true)"
      >
        <mat-icon svgIcon="refresh" />{{ connections.isChecking() ? "Checking…" : "Check again" }}
      </button>
      <button mat-flat-button mat-dialog-close type="button">Close</button>
    </mat-dialog-actions>
  `,
  styles: `
    ul {
      display: grid;
      gap: 20px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      gap: 14px;
    }
    mat-icon {
      flex: none;
    }
    .fine mat-icon {
      color: var(--mat-sys-primary);
    }
    .problem mat-icon,
    .problem .state {
      color: var(--app-warn);
    }
    h3 {
      display: flex;
      flex-wrap: wrap;
      gap: 0 10px;
      margin: 0;
      font-size: 1rem;
      font-weight: 600;
      color: var(--mat-sys-on-surface);
    }
    .state {
      font-weight: 400;
      color: var(--mat-sys-on-surface-variant);
    }
    p {
      margin: 2px 0 0;
      overflow-wrap: anywhere;
    }
    .purpose {
      font-size: 0.8125rem;
    }
    .reason {
      color: var(--mat-sys-on-surface);
    }
    .error {
      margin-bottom: 16px;
      padding: 10px 14px;
      border-radius: 12px;
      color: var(--mat-sys-on-surface);
      background: var(--app-error-surface);
    }
  `,
})
export class ConnectionsDialog {
  protected readonly connections = inject(Connections);

  protected readonly services = computed(() => {
    const status = this.connections.status();
    if (!status) return [];
    return SERVICES.map(({ key, name }) => {
      const { state, reason, version, lastChecked } = status[key];
      const broken = isBroken(state);
      return {
        name,
        state,
        reason,
        version,
        label: STATES[state],
        purpose: PURPOSES[key],
        isBroken: broken,
        icon: broken ? "warning" : state === "connected" ? "check-circle" : "help",
        /** The others are not asked anything just to check them. */
        isDirect: key === "sonarr" || key === "radarr",
        time: lastChecked && new Date(lastChecked).toLocaleTimeString([], { timeStyle: "short" }),
      };
    });
  });

  protected readonly announcement = computed(() => {
    if (this.connections.isChecking()) return "Checking the connections…";
    const problems = this.connections.problems();
    if (problems.length > 0) return `Problem with ${problems.join(" and ")}.`;
    return this.connections.status() ? "All is well." : "";
  });
}
