import { describe, expect, it, vi } from "vitest";
import { analyse } from "@/lib/analysis";
import type { MixPlan } from "@/lib/mix";
import type { PlanClient } from "@/lib/plan-claude";
import { planMix } from "@/lib/plan-mix";
import { melodyLoop } from "./fixtures";

const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 500 * i) / 44100));
const reading = analyse(tone, tone, 44100);
const readings = { stems: { melody: reading }, mix: reading };
const plan: MixPlan = { moves: [], masterGainDb: null, masterGlue: null, done: true, summary: "Fine." };

function client(reply: object): PlanClient & { calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    beta: { messages: { stream: vi.fn((params: Record<string, unknown>) => {
      calls.push(params);
      return { on: () => {}, finalMessage: async () => reply };
    }) as never } },
  };
}

const prompt = (fake: { calls: Record<string, unknown>[] }) => JSON.stringify(fake.calls[0].messages);

describe("the mix engineer's briefing", () => {
  it("gets real measurements and the producer's goal", async () => {
    const fake = client({ stop_reason: "end_turn", parsed_output: plan });
    await planMix({ loop: melodyLoop(), goal: "more punch", readings, rounds: [] }, fake);
    expect(prompt(fake)).toContain("Goal: more punch");
    expect(prompt(fake)).toContain(`rms ${reading.rmsDb} dB`);
    expect(prompt(fake)).toContain("bands dB");
  });

  it("caches its own instructions, which are separate from the composer's", async () => {
    const fake = client({ stop_reason: "end_turn", parsed_output: plan });
    await planMix({ loop: melodyLoop(), goal: "x", readings, rounds: [] }, fake);
    const [system] = fake.calls[0].system as { text: string; cache_control: unknown }[];
    expect(system.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(system.text).toContain("mix engineer");
    expect(system.text).not.toContain("A minor");
    expect(fake.calls[0].tools).toBeUndefined();
  });

  it("runs on Sonnet at low effort to keep mixing cheap", async () => {
    const fake = client({ stop_reason: "end_turn", parsed_output: plan });
    await planMix({ loop: melodyLoop(), goal: "x", readings, rounds: [] }, fake);
    expect(fake.calls[0].model).toBe("claude-sonnet-5-5");
    expect((fake.calls[0].output_config as { effort: string }).effort).toBe("low");
  });

  it("narrows to one track for Improve", async () => {
    const fake = client({ stop_reason: "end_turn", parsed_output: plan });
    await planMix({ loop: melodyLoop(), goal: "Improve the Melody track.", readings, rounds: [], focus: "melody" }, fake);
    expect(prompt(fake)).toContain("Work only on the melody track");
  });

  it("shows what earlier rounds did, and ends on the last one", async () => {
    const fake = client({ stop_reason: "end_turn", parsed_output: plan });
    const move = { track: "melody", gainDb: -3, pan: null, lowCutHz: null, lowDb: null, midDb: null, midHz: null, highDb: null, comp: null, reverb: null, delay: null, why: "too loud" };
    const round = { moves: [move], summary: "s", before: readings };
    await planMix({ loop: melodyLoop(), goal: "x", readings, rounds: [round, round] }, fake);
    expect(prompt(fake)).toContain("gainDb -3");
    expect(prompt(fake)).toContain("too loud");
    expect(prompt(fake)).toContain("last round");
  });

  it("fails plainly on an unreadable reply", async () => {
    await expect(planMix({ loop: melodyLoop(), goal: "x", readings, rounds: [] }, client({ stop_reason: "end_turn", parsed_output: {} }))).rejects.toThrow(/could not read/);
  });
});
