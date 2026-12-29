import { Component, ViewEncapsulation } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";

import themeScript from "../../public/theme.js" with { loader: "text" };
import { THEMES } from "../app/core/theme";

/** Brings the compiled styles into the page, for the test to read. */
@Component({ selector: "app-styles", template: "", styleUrl: "../styles.scss", encapsulation: ViewEncapsulation.None })
class Styles {}

/** Red, green and blue up to 255, and how opaque it is, up to 1. */
type Color = readonly [number, number, number, number];

/** What each scheme sets itself, by its name. */
const schemes = new Map<string, Map<string, string>>();

beforeEach(() => {
  TestBed.createComponent(Styles);
  const css = [...document.querySelectorAll("style")]
    .map((style) => style.textContent)
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  schemes.clear();
  // Only blocks without others in them. Those of the schemes are such.
  for (const [, selector, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    for (const { name } of THEMES) {
      if (!selector.split(",").some((part) => part.trim().replace(/["']/g, "") === `[data-theme=${name}]`)) continue;
      const values = schemes.get(name) ?? new Map<string, string>();
      schemes.set(name, values);
      for (const [, property, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) {
        values.set(property, value.replace(/\s+/g, " ").trim());
      }
    }
  }
});

/** The parts between the commas that aren't in parentheses. */
function split(text: string): string[] {
  return text.split(/,(?![^(]*\))/).map((part) => part.trim());
}

/** Works out a color from the few functions that the schemes use. */
function resolve(theme: string, value: string): Color {
  const values = schemes.get(theme);
  const [, name, inner] = /^([\w-]+)\((.*)\)$/.exec(value) ?? [];
  if (name === "var") {
    // Every theme also has what styles.scss sets for the whole page.
    const found = values?.get(inner) ?? schemes.get("light")?.get(inner);
    if (found === undefined) throw new Error(`${theme} has no ${inner}.`);
    return resolve(theme, found);
  }
  if (name === "light-dark") {
    const [light, dark] = split(inner);
    return resolve(theme, values?.get("color-scheme") === "dark" ? dark : light);
  }
  if (name === "color-mix") {
    const [, first, second] = split(inner);
    const [, color, percentage] = /^(.*) (\d+)%$/.exec(first) ?? [];
    const share = Number(percentage) / 100;
    return mix(resolve(theme, color), resolve(theme, second), share);
  }
  if (value === "transparent") return [0, 0, 0, 0];
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
  if (!hex) throw new Error(`${theme} has a color that this test can't read: ${value}`);
  const digits = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
  return [r, g, b, 1];
}

/** As color-mix() does it in sRGB: what is transparent has no color to add. */
function mix(first: Color, second: Color, share: number): Color {
  const alpha = first[3] * share + second[3] * (1 - share);
  const part = (i: 0 | 1 | 2) => (first[i] * first[3] * share + second[i] * second[3] * (1 - share)) / (alpha || 1);
  return [part(0), part(1), part(2), alpha];
}

/** What is seen of a variable, or of one that is on another, as "a on b". */
function seen(theme: string, name: string): Color {
  const [top, below] = name.split(" on ").map((variable) => resolve(theme, `var(--${variable})`));
  if (!below) return top;
  const [r, g, b, alpha] = top;
  return mix([r, g, b, 1], below, alpha);
}

function luminance(color: Color): number {
  const [r, g, b] = color
    .slice(0, 3)
    .map((part) => part / 255)
    .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(theme: string, first: string, second: string): number {
  const [low, high] = [first, second]
    .map((name) => luminance(seen(theme, name)))
    .sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

const PLAIN = ["mat-sys-surface", "app-card", "mat-sys-surface-container", "mat-sys-surface-container-high"];
const QUIET = [...PLAIN, "app-quiet-surface"];
const TINTED = ["app-warn-surface", "app-error-surface"];
/** Cards without a certain match, and what they say about it. */
const MATCH = [
  "app-missing-card",
  "app-doubtful-card",
  "app-match-panel on app-missing-card",
  "app-match-panel on app-doubtful-card",
  "app-match-panel on app-card",
];

/** The colors of texts, and what they are on. They need a contrast of 4.5. */
const TEXTS: Record<string, readonly string[]> = {
  "mat-sys-on-surface": [...QUIET, ...TINTED, ...MATCH, "mat-sys-surface-container-highest"],
  "mat-sys-on-surface-variant": [...QUIET, ...TINTED, ...MATCH, "mat-sys-surface-container-highest"],
  "mat-sys-primary": [...QUIET, ...MATCH, "app-warn-surface"],
  "app-link": [...QUIET, "app-warn-surface"],
  "app-warn": [...QUIET, "app-warn-surface"],
  "mat-sys-error": [...QUIET, ...MATCH],
  "mat-sys-on-primary": ["mat-sys-primary"],
  "mat-sys-on-error": ["mat-sys-error"],
  "mat-sys-on-secondary": ["mat-sys-secondary"],
  "mat-sys-on-tertiary": ["mat-sys-tertiary"],
  "mat-sys-on-primary-container": ["mat-sys-primary-container"],
  "mat-sys-on-secondary-container": ["mat-sys-secondary-container"],
  "mat-sys-on-tertiary-container": ["mat-sys-tertiary-container"],
  "mat-sys-on-error-container": ["mat-sys-error-container"],
  "mat-sys-inverse-on-surface": ["mat-sys-inverse-surface"],
  "mat-sys-inverse-primary": ["mat-sys-inverse-surface"],
  "app-on-error-notice": ["app-error-notice"],
};

/** Edges of controls and the focus, which need 3. */
const CONTROLS: Record<string, readonly string[]> = {
  "mat-sys-outline": [...PLAIN, ...MATCH],
  "app-focus": [...QUIET, ...TINTED, ...MATCH],
};

function tooLow(theme: string, pairs: Record<string, readonly string[]>, least: number): string[] {
  return Object.entries(pairs).flatMap(([color, surfaces]) =>
    surfaces
      .map((surface) => ({ surface, ratio: contrast(theme, color, surface) }))
      .filter(({ ratio }) => ratio < least)
      .map(({ surface, ratio }) => `${color} on ${surface}: ${ratio.toFixed(2)}`)
  );
}

describe.each(THEMES)("the theme $label", ({ name, color }) => {
  it("can be read", () => {
    expect(tooLow(name, TEXTS, 4.5)).toEqual([]);
    expect(tooLow(name, CONTROLS, 3)).toEqual([]);
  });

  it("sets every color that Light and Dark have", () => {
    // Material has the first ones for elements that look the same in every theme,
    // which Animetarr doesn't have. The others are for shadows and backdrops.
    const isShared = (property: string) => /-fixed|-neutral|-scrim$|mat-sys-shadow$/.test(property);
    // What only follows from other variables is right without being set.
    const colors = [...(schemes.get("light") ?? [])]
      .filter(([property, value]) => /light-dark\(|#[\da-f]{3}/i.test(value) && !isShared(property))
      .map(([property]) => property);
    expect(colors.length).toBeGreaterThan(40);
    expect(colors.filter((property) => !schemes.get(name)?.has(property))).toEqual([]);
  });

  it("has the same background for the bars of the browser", () => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    expect(resolve(name, "var(--mat-sys-surface)")).toEqual([r, g, b, 1]);
  });
});

it("knows the same themes before the UI is loaded", () => {
  const known = [...themeScript.matchAll(/^\s+"?([\w-]+)"?: "(#\w{6})",$/gm)].map(([, name, color]) => ({ name, color }));
  expect(known).toEqual(THEMES.map(({ name, color }) => ({ name, color })));
});
