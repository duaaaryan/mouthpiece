import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { aiReady, editLoop } from "@/lib/edit";
import { LoopSchema } from "@/lib/loop";
import { EditRejected } from "@/lib/ops";
import { PlanFailed } from "@/lib/plan-claude";

const Body = z.object({ loop: z.unknown(), instruction: z.string().trim().min(1) });
const NO_KEY = "AI edits are off. Add ANTHROPIC_API_KEY to web/.env.local and restart the app.";

function plainError(error: unknown): string {
  if (error instanceof EditRejected || error instanceof PlanFailed) return error.message;
  if (error instanceof Anthropic.RateLimitError) return "Claude is busy. Try again in a moment.";
  if (error instanceof Anthropic.AuthenticationError) return "Claude rejected the API key. Check web/.env.local.";
  return "Could not reach Claude. Your loop is unchanged.";
}

export function GET() {
  return NextResponse.json({ ready: aiReady() });
}

/** Replies with one JSON event per line, so notes reach the timeline as Claude writes them. */
export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "Type what you want to change, then try again." }, { status: 400 });
  }
  const parsedLoop = LoopSchema.safeParse(body.data.loop);
  if (!parsedLoop.success) {
    const issue = parsedLoop.error.issues[0];
    console.warn(`Unreadable loop at ${issue?.path.join(".")}: ${issue?.message}`);
    return NextResponse.json({ error: "This loop could not be read. Reload the page and try again." }, { status: 400 });
  }
  if (!aiReady()) return NextResponse.json({ error: NO_KEY }, { status: 503 });

  const loop = parsedLoop.data;
  const { instruction } = body.data;
  const encoder = new TextEncoder();
  const events = new ReadableStream({
    async start(controller) {
      const send = (event: object) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await editLoop(loop, instruction, {
          onOps: (ops) => send({ type: "partial", ops }),
          onRetry: () => send({ type: "retry" }),
          onSearch: () => send({ type: "search" }),
        });
        const { usage } = result;
        console.log(`Edit tokens: ${usage.cache_read_input_tokens} cached, ${usage.cache_creation_input_tokens} written, ${usage.input_tokens} new, ${usage.output_tokens} out`);
        send({ type: "done", ...result });
      } catch (error) {
        console.warn(`Edit refused: "${instruction}":`, error instanceof Error ? error.message : error);
        send({ type: "error", error: plainError(error) });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(events, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
}
