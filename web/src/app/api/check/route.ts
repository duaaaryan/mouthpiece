import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { checkTake } from "@/lib/check-agent";
import { aiReady } from "@/lib/edit";
import { MODES, NoteSchema, TONICS } from "@/lib/loop";
import { PlanFailed } from "@/lib/plan-claude";

export const maxDuration = 180;

const Take = z.object({
  bpm: z.number().min(40).max(240),
  bars: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
  key: z.object({ tonic: z.enum(TONICS), mode: z.enum(MODES) }),
  latencyMs: z.number().min(0).max(2000),
  notes: z.array(NoteSchema).min(1).max(512),
});

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const audio = form?.get("audio");
  const take = Take.safeParse(JSON.parse(String(form?.get("take") ?? "null")));
  if (!(audio instanceof Blob) || audio.size > 25 * 1024 * 1024 || !take.success) {
    return NextResponse.json({ error: "That take could not be read. Record it again." }, { status: 400 });
  }
  if (!aiReady()) {
    return NextResponse.json({ error: "Checking is off. Add ANTHROPIC_API_KEY to web/.env and restart the app." }, { status: 503 });
  }
  try {
    const started = Date.now();
    const result = await checkTake({ ...take.data, audio });
    console.log(`Check: ${take.data.notes.length} -> ${result.notes.length} notes, ${result.codeRuns} code runs, ${Math.round((Date.now() - started) / 1000)} s`);
    return NextResponse.json(result);
  } catch (error) {
    console.warn("Check failed:", error instanceof Error ? error.message : error);
    if (error instanceof PlanFailed) return NextResponse.json({ error: `${error.message} Your take is unchanged.` }, { status: 422 });
    if (error instanceof Anthropic.AuthenticationError) {
      return NextResponse.json({ error: "Claude rejected the API key in web/.env. Add a valid key and restart the app." }, { status: 401 });
    }
    if (error instanceof Anthropic.RateLimitError) return NextResponse.json({ error: "Claude is busy. Try again in a moment." }, { status: 429 });
    return NextResponse.json({ error: "Could not reach Claude. Your take is unchanged." }, { status: 502 });
  }
}
