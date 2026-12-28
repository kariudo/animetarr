import { Component, ViewEncapsulation } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";

import themeScript from "../../public/theme.js" with { loader: "text" };
import { THEMES } from "../app/core/theme";

/** Brings the compiled styles into the page, for the test to read. */
@Component({ selector: "app-styles", template: "", styleUrl: "../styles.scss", encapsulation: ViewEncapsulation.None })
class Styles {}

type Rgb = readonly [number, number, number];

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
function resolve(theme: string, value: string): Rgb {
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
    const other = resolve(theme, second);
    const [r, g, b] = resolve(theme, color).map((part, i) => part * share + other[i] * (1 - share));
    return [r, g, b];
  }
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
  if (!hex) throw new Error(`${theme} has a color that this test can't read: ${value}`);
  const digits = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16));
  return [r, g, b];
}

function luminance(color: Rgb): number {
  const [r, g, b] = color
    .map((part) => part / 255)
    .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(theme: string, first: string, second: string): number {
  const [low, high] = [first, second]
    .map((name) => luminance(resolve(theme, `var(--${name})`)))
    .sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

const PLAIN = ["mat-sys-surface", "app-card", "mat-sys-surface-container", "mat-sys-surface-container-high"];
const QUIET = [...PLAIN, "app-quiet-surface"];
const TINTED = ["app-warn-surface", "app-error-surface"];

/** The colors of texts, and what they are on. They need a contrast of 4.5. */
const TEXTS: Record<string, readonly string[]> = {
  "mat-sys-on-surface": [...QUIET, ...TINTED, "mat-sys-surface-container-highest"],
  "mat-sys-on-surface-variant": [...QUIET, ...TINTED, "mat-sys-surface-container-highest"],
  "mat-sys-primary": [...QUIET, "app-warn-surface"],
  "app-link": [...QUIET, "app-warn-surface"],
  "app-warn": [...QUIET, "app-warn-surface"],
  "mat-sys-error": QUIET,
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
  "mat-sys-outline": PLAIN,
  "app-focus": [...QUIET, ...TINTED],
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
    expect(resolve(name, "var(--mat-sys-surface)")).toEqual([r, g, b]);
  });
});

it("knows the same themes before the UI is loaded", () => {
  const known = [...themeScript.matchAll(/^\s+"?([\w-]+)"?: "(#\w{6})",$/gm)].map(([, name, color]) => ({ name, color }));
  expect(known).toEqual(THEMES.map(({ name, color }) => ({ name, color })));
});
