import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nameChord } from "@/lib/chords";

const css = readFileSync("src/app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const components = ["src/components/Studio.tsx", "src/components/Track.tsx"].map((file) => readFileSync(file, "utf8")).join("\n");

// Component rules only: tokens live in the three theme blocks at the top of the file.
const rules = css.slice(css.indexOf("* { box-sizing"));
const FONT_FAMILY = "font-archivo";

describe("design standard (DESIGN.md)", () => {
  it("has no raw colours outside the tokens", () => {
    expect(rules.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)).toBeNull();
    expect(components.match(/#[0-9a-fA-F]{6}\b/g)).toBeNull();
  });

  it("has no shadows", () => {
    expect(rules.match(/box-shadow:\s*(?!none)/g)).toBeNull();
  });

  it("uses gradients only for the musical grid", () => {
    for (const gradient of rules.match(/linear-gradient\([^;]*?\)\)?/g) ?? []) {
      expect(gradient).toMatch(/to right, var\(--grid/);
    }
  });

  it("takes font sizes from the scale", () => {
    const sizes = [...rules.matchAll(/font-size:\s*([^;]+);/g)].map((match) => match[1].trim());
    expect(sizes.length).toBeGreaterThan(5);
    for (const size of sizes) expect(size).toMatch(/^var\(--text-(xs|sm|md|lg|xl)\)$/);
  });

  it("takes spacing from the scale", () => {
    const spacing = [...rules.matchAll(/(?:^|[\s;{])(?:gap|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?):\s*([^;]+);/g)].map((m) => m[1]);
    expect(spacing.length).toBeGreaterThan(10);
    for (const value of spacing) {
      for (const part of value.replace(/max\([^;]*$/g, "0").split(/\s+/)) {
        expect(part).toMatch(/^(0|1px|auto|var\(--space-\d\))$/);
      }
    }
  });

  it("has no spinners or shimmer", () => {
    expect(rules.match(/@keyframes\s+(?!step|listen|land|rise|drain)\w+/g)).toBeNull();
  });

  it("stops animation for people who ask for reduced motion", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.sequencer i, \.note, \.step, \.reply, \.reply-time i \{ animation: none; \}/);
  });

  it("has no pill shapes on controls", () => {
    expect(rules.match(/border-radius:\s*999/g)).toBeNull();
  });

  it("reserves red for recording", () => {
    const uses = rules.split("}").filter((rule) => rule.includes("var(--record)"));
    for (const rule of uses) expect(rule.trim()).toMatch(/^(\.rec|\.take)/);
  });

  it("loads one type family", () => {
    expect(readFileSync("src/app/layout.tsx", "utf8").match(/from "next\/font\/google"/g)).toHaveLength(1);
    expect(css).toContain(FONT_FAMILY);
  });
});

describe("chord labels", () => {
  const cMajor = { tonic: "C", mode: "major" } as const;
  it("names triads in any voicing", () => {
    expect(nameChord(cMajor, [48, 52, 55])).toBe("C");
    expect(nameChord(cMajor, [55, 59, 62])).toBe("G");
    expect(nameChord(cMajor, [57, 60, 64])).toBe("Am");
  });
  it("stays quiet for anything else", () => {
    expect(nameChord(cMajor, [48, 50])).toBeNull();
  });
});
