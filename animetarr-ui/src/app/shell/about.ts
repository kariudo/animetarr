import { Component, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { catchError, of } from "rxjs";

import { Api } from "../core/api";
import { LINKS } from "../core/links";

@Component({
  selector: "app-about",
  imports: [MatButtonModule, MatDialogModule, MatIconModule],
  templateUrl: "./about.html",
  styleUrl: "./about.scss",
})
export class About {
  protected readonly links = LINKS;
  protected readonly version = toSignal(
    inject(Api)
      .version()
      .pipe(catchError(() => of("unknown")))
  );
}
