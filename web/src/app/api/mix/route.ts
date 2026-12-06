import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiReady } from "@/lib/edit";
import { LoopSchema } from "@/lib/loop";
import { applyMixPlan, MixMoveSchema } from "@/lib/mix";
import { PlanFailed } from "@/lib/plan-claude";
import { planMix } from "@/lib/plan-mix";

const ReadingSchema = z.object({
  peakDb: z.number(),
  rmsDb: z.number(),
  crestDb: z.number(),
  bandsDb: z.array(z.number()),
  centroidHz: z.number(),
  width: z.number(),
  activity: z.number(),
});
const ReadingsSchema = z.object({ stems: z.record(z.string(), ReadingSchema), mix: ReadingSchema });
const Body = z.object({
  loop: LoopSchema,
  goal: z.string().trim().min(1),
  readings: ReadingsSchema,
  focus: z.string().optional(),
  rounds: z.array(z.object({ moves: z.array(MixMoveSchema), summary: z.string(), before: ReadingsSchema })),
});

export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    console.warn("Unreadable mix request:", body.error.issues[0]?.path.join("."), body.error.issues[0]?.message);
    return NextResponse.json({ error: "The mix could not be read. Reload the page and try again." }, { status: 400 });
  }
  if (!aiReady()) {
    return NextResponse.json({ error: "AI mixing is off. Add ANTHROPIC_API_KEY to web/.env and restart the app." }, { status: 503 });
  }
  try {
    const plan = await planMix(body.data);
    if (body.data.focus) plan.moves = plan.moves.filter((move) => move.track === body.data.focus);
    return NextResponse.json({ plan, loop: applyMixPlan(body.data.loop, plan) });
  } catch (error) {
    console.warn(`Mix failed: "${body.data.goal}":`, error instanceof Error ? error.message : error);
    if (error instanceof PlanFailed) return NextResponse.json({ error: error.message }, { status: 422 });
    if (error instanceof Anthropic.RateLimitError) return NextResponse.json({ error: "Claude is busy. Try again in a moment." }, { status: 429 });
    if (error instanceof Anthropic.AuthenticationError) {
      return NextResponse.json({ error: "Claude rejected the API key in web/.env. Add a valid key and restart the app." }, { status: 401 });
    }
    return NextResponse.json({ error: "Could not reach Claude. Your mix is unchanged." }, { status: 502 });
  }
}
