import { NextResponse } from "next/server";
import { LoopSchema } from "@/lib/loop";
import { listLoops, saveLoop } from "@/lib/store";

export async function GET() {
  return NextResponse.json({ loops: await listLoops() });
}

export async function POST(request: Request) {
  const loop = LoopSchema.safeParse(await request.json().catch(() => null));
  if (!loop.success) return NextResponse.json({ error: "That is not a valid loop." }, { status: 400 });
  return NextResponse.json(await saveLoop(loop.data), { status: 201 });
}
