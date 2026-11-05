import { existsSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import catalogue from "@/lib/instruments.json";
import { DEFAULT_INSTRUMENT, DRUM_PITCHES, INSTRUMENTS, LAYER_KINDS } from "@/lib/loop";
import { STYLE_INSTRUMENTS } from "@/lib/styles";

const ROOT = "public/instruments";

describe("instrument library", () => {
  const kits = ["acoustic kit", "electronic kit"];

  it("has samples on disk for every instrument", () => {
    for (const [id, spec] of Object.entries(catalogue.sampled)) {
      const [low, high] = spec.octaves;
      const files = readdirSync(`${ROOT}/${id.replace(/ /g, "-")}`);
      expect(files).toHaveLength((high - low + 1) * 4);
    }
  });

  it("plays a hummed melody back as a voice by default", () => {
    expect(DEFAULT_INSTRUMENT.melody).toBe("voices");
    expect(catalogue.sampled.voices.label).toBe("Voice");
  });

  it("has every drum on disk", () => {
    for (const [name, drum] of Object.entries(catalogue.kit)) {
      expect(drum.files.length).toBeGreaterThan(0);
      drum.files.forEach((_, index) => expect(existsSync(`${ROOT}/kit/${name.replace(/ /g, "-")}-${index}.mp3`)).toBe(true));
    }
  });

  it("offers only instruments that exist", () => {
    for (const kind of LAYER_KINDS) {
      for (const id of INSTRUMENTS[kind]) {
        expect(id in catalogue.sampled || kits.includes(id)).toBe(true);
      }
      expect(INSTRUMENTS[kind]).toContain(DEFAULT_INSTRUMENT[kind]);
    }
  });

  it("gives every style a sound each track can use", () => {
    for (const palette of Object.values(STYLE_INSTRUMENTS)) {
      for (const [kind, id] of Object.entries(palette)) {
        expect(INSTRUMENTS[kind as keyof typeof INSTRUMENTS]).toContain(id);
      }
    }
  });

  it("covers every drum the kit promises", () => {
    expect(Object.values(catalogue.kit).map((d) => d.pitch).sort()).toEqual([...DRUM_PITCHES].sort());
  });

  it("credits its sources", () => {
    expect(existsSync(`${ROOT}/CREDITS.md`)).toBe(true);
  });
});
