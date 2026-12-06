import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiReady } from "@/lib/edit";
import { MODES, NoteSchema, TONICS } from "@/lib/loop";
import { PlanFailed } from "@/lib/plan-claude";
import { applyTidy, planTidy } from "@/lib/tidy";

const Body = z.object({
  bpm: z.number().min(40).max(240),
  bars: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
  key: z.object({ tonic: z.enum(TONICS), mode: z.enum(MODES) }),
  notes: z.array(NoteSchema).min(1).max(512),
  sung: z.array(z.number()),
}).refine((take) => take.sung.length === take.notes.length, "sung must match notes");

export async function POST(request: Request) {
  const take = Body.safeParse(await request.json().catch(() => null));
  if (!take.success) return NextResponse.json({ error: "That take could not be read. Record it again." }, { status: 400 });
  if (!aiReady()) {
    return NextResponse.json({ error: "Tidying is off. Add ANTHROPIC_API_KEY to web/.env and restart the app." }, { status: 503 });
  }
  try {
    const plan = await planTidy(take.data);
    return NextResponse.json({ notes: applyTidy(take.data, plan), summary: plan.summary });
  } catch (error) {
    console.warn("Tidy failed:", error instanceof Error ? error.message : error);
    if (error instanceof PlanFailed) return NextResponse.json({ error: `${error.message} Your take is unchanged.` }, { status: 422 });
    if (error instanceof Anthropic.AuthenticationError) {
      return NextResponse.json({ error: "Claude rejected the API key in web/.env. Add a valid key and restart the app." }, { status: 401 });
    }
    if (error instanceof Anthropic.RateLimitError) return NextResponse.json({ error: "Claude is busy. Try again in a moment." }, { status: 429 });
    return NextResponse.json({ error: "Could not reach Claude. Your take is unchanged." }, { status: 502 });
  }
}
