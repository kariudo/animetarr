import { Component } from "@angular/core";

/** The name in its own lettering, in which an "A" looks like a triangle. */
@Component({
  selector: "app-wordmark",
  template: `<span aria-hidden="true">Animet<b>a</b>rr</span><span class="cdk-visually-hidden">Animetarr</span>`,
  styles: `
    span {
      font-family: "Major Mono Display", monospace;
      letter-spacing: -0.04em;
      white-space: nowrap;
    }
    b {
      font-weight: inherit;
      color: var(--mat-sys-primary);
    }
  `,
})
export class Wordmark {}
