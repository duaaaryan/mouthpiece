import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { describe, expect, it, vi } from "vitest";
import { aiReady, editLoop } from "@/lib/edit";
import { EditPlanSchema, EditRejected } from "@/lib/ops";
import { describeLoop, MODEL, PlanFailed, planWithClaude, type PlanClient } from "@/lib/plan-claude";
import { melodyLoop } from "./fixtures";

function sequenceClient(replies: (object & { chunks?: string[] })[]): PlanClient & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    beta: {
      messages: {
        stream: vi.fn((params: unknown) => {
          const reply = replies[calls.length];
          calls.push(params);
          let listener: (delta: string, snapshot: string) => void = () => {};
          return {
            on: (event: string, callback: typeof listener) => { if (event === "text") listener = callback; },
            finalMessage: async () => {
              let snapshot = "";
              for (const chunk of reply.chunks ?? []) {
                snapshot += chunk;
                listener(chunk, snapshot);
              }
              return reply;
            },
          };
        }) as never,
      },
    },
  };
}

const fakeClient = (reply: object) => sequenceClient([reply, reply]);

const searchBlocks = (query: string, content: unknown) => [
  { type: "server_tool_use", id: "s1", name: "web_search", input: { query } },
  { type: "web_search_tool_result", tool_use_id: "s1", content },
];

const answer = (ops: object[], explanation = "ok") => ({ stop_reason: "end_turn", parsed_output: { ops, explanation } });

describe("Claude planner", () => {
  it("sends the model, the fallback beta and every note of the loop", async () => {
    const client = fakeClient(answer([]));
    await planWithClaude(melodyLoop(), "improvise", { client });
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
    const result = await editLoop(melodyLoop(), "improvise", { client });
    expect(result.explanation).toBe("Answered the melody.");
    expect(result.loop.layers.map((layer) => layer.kind)).toEqual(["melody", "improv"]);
  });

  it("gives Claude one chance to fix a rejected plan, and tells it why", async () => {
    const replies = [answer([{ op: "set_tempo", bpm: 9000 }]), answer([{ op: "set_tempo", bpm: 120 }], "Faster.")];
    const client = sequenceClient(replies);
    const result = await editLoop(melodyLoop(), "faster", { client });
    expect(result.loop.bpm).toBe(120);
    expect(client.calls).toHaveLength(2);
    expect(JSON.stringify(client.calls[1])).toContain("Tempo must be");
  });

  it("gives up after the second rejection, keeping the loop", async () => {
    const start = melodyLoop();
    const bad = answer([{ op: "set_tempo", bpm: 9000 }]);
    const client = sequenceClient([bad, bad]);
    await expect(editLoop(start, "faster", { client })).rejects.toThrow(EditRejected);
    expect(client.calls).toHaveLength(2);
    expect(start.bpm).toBe(100);
  });

  it.each([
    [{ stop_reason: "refusal" }, /declined/],
    [{ stop_reason: "max_tokens" }, /too long/],
    [{ stop_reason: "end_turn", parsed_output: { nonsense: true } }, /could not read/],
  ])("fails plainly on %j", async (reply, reason) => {
    await expect(editLoop(melodyLoop(), "sadder", { client: fakeClient(reply) })).rejects.toThrow(reason);
    await expect(editLoop(melodyLoop(), "sadder", { client: fakeClient(reply) })).rejects.toBeInstanceOf(PlanFailed);
  });

  it("reports notes as they arrive, and reports each one once", async () => {
    const note = (pitch: number) => `{"pitch":${pitch},"start":0,"duration":1,"velocity":0.8}`;
    const text = `{"ops":[{"op":"write_notes","layer":"improv","notes":[${note(76)},${note(74)}]}],"explanation":"Hi."}`;
    const reply = {
      stop_reason: "end_turn",
      parsed_output: JSON.parse(text),
      chunks: text.match(/.{1,9}/g) as string[],
    };
    const seen: number[] = [];
    await editLoop(melodyLoop(), "improvise", {
      client: sequenceClient([reply]),
      onOps: (ops) => seen.push(((ops.at(-1) as { notes?: unknown[] })?.notes ?? []).length),
    });
    expect(seen.at(-1)).toBe(2);
    expect(new Set(seen.slice(1)).size).toBe(seen.length - 1);
  });

  it("offers Claude web search and reports what it looked up", async () => {
    const reply = {
      ...answer([{ op: "set_tempo", bpm: 120 }]),
      content: searchBlocks("bossa nova groove", [{ type: "web_search_result" }]),
    };
    const client = sequenceClient([reply]);
    const result = await editLoop(melodyLoop(), "make it bossa nova", { client });
    expect(result.searches).toEqual(["bossa nova groove"]);
    expect(result.searchFailures).toEqual([]);
    expect(JSON.stringify(client.calls[0])).toContain("web_search_20260209");
  });

  it("caches the system prompt and keeps the loop and request after the cache point", async () => {
    const client = sequenceClient([answer([])]);
    await editLoop(melodyLoop(), "faster", { client });
    const { system, messages } = client.calls[0] as { system: { text: string; cache_control: object }[]; messages: { content: string }[] };
    expect(system).toHaveLength(1);
    expect(system[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(system[0].text).not.toContain("A minor");
    expect(messages[0].content).toContain("Request: faster");
  });

  it("sends a byte-identical cached prefix for different loops", async () => {
    const client = sequenceClient([answer([]), answer([])]);
    await editLoop(melodyLoop("minor"), "faster", { client });
    await editLoop(melodyLoop("major"), "write a solo", { client });
    const prefix = (call: unknown) => {
      const { tools, system, output_config } = call as Record<string, unknown>;
      return JSON.stringify({ tools, system, output_config });
    };
    expect(prefix(client.calls[0])).toBe(prefix(client.calls[1]));
  });

  it("adds up tokens across turns, so cache hits can be watched", async () => {
    const paused = { stop_reason: "pause_turn", content: [], usage: { cache_read_input_tokens: 100, input_tokens: 5 } };
    const final = { ...answer([]), usage: { cache_read_input_tokens: 200, input_tokens: 7 } };
    const result = await editLoop(melodyLoop(), "bossa", { client: sequenceClient([paused, final]) });
    expect(result.usage.cache_read_input_tokens).toBe(300);
    expect(result.usage.input_tokens).toBe(12);
  });

  it("asks for results directly, because code-filtered results made searches fail", async () => {
    const client = sequenceClient([answer([])]);
    await editLoop(melodyLoop(), "faster", { client });
    const { tools } = client.calls[0] as { tools: { allowed_callers: string[] }[] };
    expect(tools[0].allowed_callers).toEqual(["direct"]);
  });

  it("reports a failed search from the result, not from Claude's words", async () => {
    const reply = {
      ...answer([{ op: "set_tempo", bpm: 120 }]),
      content: searchBlocks("jazz rap", { type: "web_search_tool_result_error", error_code: "too_many_requests" }),
    };
    const result = await editLoop(melodyLoop(), "make it jazz rap", { client: sequenceClient([reply]) });
    expect(result.searches).toEqual([]);
    expect(result.searchFailures).toEqual(["too_many_requests"]);
  });

  it("continues a turn the server paused during a search", async () => {
    const paused = { stop_reason: "pause_turn", content: searchBlocks("bossa nova", [{ type: "web_search_result" }]) };
    const client = sequenceClient([paused, answer([{ op: "set_tempo", bpm: 120 }])]);
    const result = await editLoop(melodyLoop(), "bossa", { client });
    expect(client.calls).toHaveLength(2);
    expect(result.searches).toEqual(["bossa nova"]);
    expect(result.loop.bpm).toBe(120);
  });

  it("says when it retries, so a preview can be dropped", async () => {
    const onRetry = vi.fn();
    const client = sequenceClient([answer([{ op: "set_tempo", bpm: 9000 }]), answer([{ op: "set_tempo", bpm: 90 }])]);
    await editLoop(melodyLoop(), "faster", { client, onRetry });
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("describes loops for the prompt", () => {
    expect(describeLoop(melodyLoop())).toContain("melody, voices:");
  });

  it("knows whether a key is configured", () => {
    expect(aiReady({})).toBe(false);
    expect(aiReady({ ANTHROPIC_API_KEY: "x" })).toBe(true);
  });
});
