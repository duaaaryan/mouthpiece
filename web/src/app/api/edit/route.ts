import { NextResponse } from "next/server";
import { z } from "zod";
import { editLoop, selectedEngine } from "@/lib/edit";
import { LoopSchema } from "@/lib/loop";
import { EditRejected } from "@/lib/ops";

const Body = z.object({ loop: LoopSchema, instruction: z.string().trim().min(1).max(500) });

export function GET() {
  return NextResponse.json({ engine: selectedEngine() });
}

export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "Send a loop and an instruction." }, { status: 400 });
  }
  try {
    return NextResponse.json(await editLoop(body.data.loop, body.data.instruction));
  } catch (error) {
    if (error instanceof EditRejected) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    throw error;
  }
}
