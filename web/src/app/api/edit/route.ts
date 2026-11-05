import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiReady, editLoop } from "@/lib/edit";
import { LoopSchema } from "@/lib/loop";
import { EditRejected } from "@/lib/ops";
import { PlanFailed } from "@/lib/plan-claude";

const Body = z.object({ loop: LoopSchema, instruction: z.string().trim().min(1).max(500) });
const NO_KEY = "AI edits are off. Add ANTHROPIC_API_KEY to web/.env.local and restart the app.";

export function GET() {
  return NextResponse.json({ ready: aiReady() });
}

export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "Send a loop and an instruction." }, { status: 400 });
  }
  if (!aiReady()) return NextResponse.json({ error: NO_KEY }, { status: 503 });
  try {
    return NextResponse.json(await editLoop(body.data.loop, body.data.instruction));
  } catch (error) {
    if (error instanceof EditRejected || error instanceof PlanFailed) {
      console.warn(`Edit refused: "${body.data.instruction}": ${error.message}`);
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    if (error instanceof Anthropic.RateLimitError) {
      return NextResponse.json({ error: "Claude is busy. Try again in a moment." }, { status: 429 });
    }
    if (error instanceof Anthropic.AuthenticationError) {
      return NextResponse.json({ error: "Claude rejected the API key. Check web/.env.local." }, { status: 502 });
    }
    if (error instanceof Anthropic.APIError) {
      return NextResponse.json({ error: "Could not reach Claude. Your loop is unchanged." }, { status: 502 });
    }
    console.error(`Edit failed: "${body.data.instruction}":`, error);
    throw error;
  }
}
