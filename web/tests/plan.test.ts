import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { describe, expect, it, vi } from "vitest";
import { aiReady, editLoop } from "@/lib/edit";
import { EditPlanSchema, EditRejected } from "@/lib/ops";
import { describeLoop, MODEL, PlanFailed, planWithClaude, type PlanClient } from "@/lib/plan-claude";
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

function sequenceClient(replies: object[]): PlanClient & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    beta: {
      messages: {
        parse: vi.fn(async (params: unknown) => {
          calls.push(params);
          return replies[calls.length - 1];
        }) as never,
      },
    },
  };
}

const answer = (ops: object[], explanation = "ok") => ({ stop_reason: "end_turn", parsed_output: { ops, explanation } });

describe("Claude planner", () => {
  it("sends the model, the fallback beta and every note of the loop", async () => {
    const client = fakeClient(answer([]));
    await planWithClaude(melodyLoop(), "improvise", client);
    const params = client.calls[0] as Record<string, never>;
    expect(params.model).toBe(MODEL);
    expect(params.fallbacks).toBe("default");
    const prompt = JSON.stringify(params.messages);
    expect(prompt).toContain("A minor");
    expect(prompt).toContain("64(E4) at 7 for 1");
  });

  it("produces an output schema the API can enforce", () => {
    const format = betaZodOutputFormat(EditPlanSchema) as unknown as { schema: object };
    const text = JSON.stringify(format.schema);
    expect(text).toContain("write_notes");
    expect(text).toContain('"additionalProperties":false');
  });

  it("applies notes Claude wrote", async () => {
    const notes = [{ pitch: 76, start: 0.5, duration: 1, velocity: 0.7 }];
    const client = fakeClient(answer([{ op: "write_notes", layer: "improv", notes }], "Answered the melody."));
    const result = await editLoop(melodyLoop(), "improvise", client);
    expect(result.explanation).toBe("Answered the melody.");
    expect(result.loop.layers.map((layer) => layer.kind)).toEqual(["melody", "improv"]);
  });

  it("gives Claude one chance to fix a rejected plan, and tells it why", async () => {
    const replies = [answer([{ op: "set_tempo", bpm: 9000 }]), answer([{ op: "set_tempo", bpm: 120 }], "Faster.")];
    const client = sequenceClient(replies);
    const result = await editLoop(melodyLoop(), "faster", client);
    expect(result.loop.bpm).toBe(120);
    expect(client.calls).toHaveLength(2);
    expect(JSON.stringify(client.calls[1])).toContain("Tempo must be");
  });

  it("gives up after the second rejection, keeping the loop", async () => {
    const start = melodyLoop();
    const bad = answer([{ op: "set_tempo", bpm: 9000 }]);
    const client = sequenceClient([bad, bad]);
    await expect(editLoop(start, "faster", client)).rejects.toThrow(EditRejected);
    expect(client.calls).toHaveLength(2);
    expect(start.bpm).toBe(100);
  });

  it.each([
    [{ stop_reason: "refusal" }, /declined/],
    [{ stop_reason: "max_tokens" }, /too long/],
    [{ stop_reason: "end_turn", parsed_output: { nonsense: true } }, /could not read/],
  ])("fails plainly on %j", async (reply, reason) => {
    await expect(editLoop(melodyLoop(), "sadder", fakeClient(reply))).rejects.toThrow(reason);
    await expect(editLoop(melodyLoop(), "sadder", fakeClient(reply))).rejects.toBeInstanceOf(PlanFailed);
  });

  it("describes loops for the prompt", () => {
    expect(describeLoop(melodyLoop())).toContain("melody, soft lead:");
  });

  it("knows whether a key is configured", () => {
    expect(aiReady({})).toBe(false);
    expect(aiReady({ ANTHROPIC_API_KEY: "x" })).toBe(true);
  });
});
