import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { describe, expect, it, vi } from "vitest";
import { editLoop, selectedEngine } from "@/lib/edit";
import { EditPlanSchema, EditRejected } from "@/lib/ops";
import { describeLoop, MODEL, planWithClaude, type PlanClient } from "@/lib/plan-claude";
import { planWithRules } from "@/lib/plan-rules";
import { melodyLoop } from "./fixtures";

function fakeClient(reply: object): PlanClient & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    beta: {
      messages: {
        parse: vi.fn(async (params: unknown) => {
          calls.push(params);
          return reply;
        }) as never,
      },
    },
  };
}

describe("rules planner", () => {
  it.each([
    ["make it sadder", "major", "change_mode"],
    ["half-time", "minor", "set_feel"],
    ["add chords", "minor", "add_chords"],
    ["lo-fi please", "minor", "set_style"],
    ["up a fifth", "minor", "transpose"],
    ["make it 140 bpm", "minor", "set_tempo"],
  ] as const)("%s", (text, mode, op) => {
    expect(planWithRules(melodyLoop(mode), text).ops.map((o) => o.op)).toContain(op);
  });

  it("does nothing for requests it does not understand", () => {
    expect(planWithRules(melodyLoop(), "order me a pizza").ops).toEqual([]);
  });

  it("uses a different move for sadder when already minor", () => {
    expect(planWithRules(melodyLoop("minor"), "sadder").ops.map((o) => o.op)).toEqual(["set_tempo", "set_dynamics"]);
  });
});

describe("Claude planner", () => {
  it("sends the model, the fallback beta and a description of the loop", async () => {
    const client = fakeClient({ stop_reason: "end_turn", parsed_output: { ops: [], explanation: "ok" } });
    await planWithClaude(melodyLoop(), "sadder", client);
    const params = client.calls[0] as Record<string, never>;
    expect(params.model).toBe(MODEL);
    expect(params.fallbacks).toBe("default");
    expect(JSON.stringify(params.messages)).toContain("A minor");
  });

  it("produces an output schema the API can enforce", () => {
    const format = betaZodOutputFormat(EditPlanSchema) as unknown as { schema: object };
    const text = JSON.stringify(format.schema);
    expect(text).toContain("change_mode");
    expect(text).toContain('"additionalProperties":false');
  });

  it("applies a valid reply", async () => {
    const client = fakeClient({
      stop_reason: "end_turn",
      parsed_output: { ops: [{ op: "set_tempo", bpm: 90 }], explanation: "Slower." },
    });
    const result = await editLoop(melodyLoop(), "slower", "claude", client);
    expect(result).toMatchObject({ engine: "claude", explanation: "Slower." });
    expect(result.loop.bpm).toBe(90);
  });

  it("rejects a schema-valid reply with unsafe values, keeping the loop", async () => {
    const start = melodyLoop();
    const client = fakeClient({
      stop_reason: "end_turn",
      parsed_output: { ops: [{ op: "set_tempo", bpm: 9000 }], explanation: "Fast." },
    });
    await expect(editLoop(start, "faster", "claude", client)).rejects.toThrow(EditRejected);
    expect(start.bpm).toBe(100);
  });

  it.each([
    [{ stop_reason: "refusal" }, /declined/],
    [{ stop_reason: "max_tokens" }, /cut off/],
    [{ stop_reason: "end_turn", parsed_output: { nonsense: true } }, /could not read/],
  ])("falls back to rules on %j", async (reply, reason) => {
    const result = await editLoop(melodyLoop("major"), "sadder", "claude", fakeClient(reply));
    expect(result.engine).toBe("rules");
    expect(result.loop.key.mode).toBe("minor");
    expect(result.warning).toMatch(reason);
  });

  it("describes loops for the prompt", () => {
    expect(describeLoop(melodyLoop())).toContain("melody (soft lead, 8 notes): A4 C5");
  });

  it("chooses the engine from the environment", () => {
    expect(selectedEngine({})).toBe("rules");
    expect(selectedEngine({ ANTHROPIC_API_KEY: "x" })).toBe("claude");
  });
});
