import { computed, effect, inject, Injectable, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom, map, merge } from "rxjs";

import { Api } from "../core/api";
import { Notices } from "../core/notices";
import { Session } from "../core/session";
import { AddShow } from "../season/add-show";

const KEY = "support-prompt";

/**
 * Asks once whether the user wants to support the author. The server decides
 * when, and remembers that it was asked; see src/services/support.ts there.
 */
@Injectable({ providedIn: "root" })
export class Support {
  private readonly api = inject(Api);
  private readonly notices = inject(Notices);
  private readonly addShow = inject(AddShow);

  private readonly hasDialog = toSignal(
    merge(
      inject(MatDialog).afterOpened.pipe(map(() => true)),
      inject(MatDialog).afterAllClosed.pipe(map(() => false))
    ),
    { initialValue: false }
  );
  /** Whether the page shows a season, without an error. */
  private readonly isSeasonShown = signal(false);
  private readonly isDue = signal(false);

  readonly isOpen = signal(false);
  /** Something needs the user's attention more, so it is not shown now. */
  readonly isBusy = computed(
    () =>
      !this.isSeasonShown() ||
      this.hasDialog() ||
      this.notices.isShowing() > 0 ||
      this.addShow.isAdding()
  );

  constructor() {
    const { signedIn } = inject(Session);
    // Leaving it alone until then counts as closing it.
    effect(() => {
      if (signedIn() === false && this.isOpen()) this.close();
    });
    effect(() => {
      if (this.isDue() && !this.isBusy()) untracked(() => void this.ask());
    });
  }

  /** The page tells what it shows, whenever that changes. */
  setSeasonShown(isShown: boolean): void {
    this.isSeasonShown.set(isShown);
    if (isShown) void this.visit();
  }

  /** Support, "No thanks" and closing all end it for good. */
  close(): void {
    this.isOpen.set(false);
    writeState("done");
  }

  private async visit(): Promise<void> {
    const state = readState();
    // Until it is closed, it stays for this session, also when reloading.
    if (state === "open") this.isOpen.set(true);
    if (state || this.isDue()) return;
    try {
      const { show } = await firstValueFrom(this.api.recordVisit({ day: today() }));
      this.isDue.set(show);
    } catch {
      // Not worth telling the user.
    }
  }

  private async ask(): Promise<void> {
    this.isDue.set(false);
    try {
      // From here on, the server never offers it again to anyone.
      const { show } = await firstValueFrom(this.api.claimSupportPrompt());
      if (!show) return;
      writeState("open");
      this.isOpen.set(true);
    } catch {
      // As above.
    }
  }
}

function today(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * "open" lasts as long as the browser tab. "done" is also kept here in case the
 * server has no volume for its data and forgets it.
 */
function readState(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function writeState(state: "open" | "done"): void {
  try {
    if (state === "open") sessionStorage.setItem(KEY, state);
    else sessionStorage.removeItem(KEY);
    localStorage.setItem(KEY, "done");
  } catch {
    // Storage is blocked. The server still remembers it.
  }
}
