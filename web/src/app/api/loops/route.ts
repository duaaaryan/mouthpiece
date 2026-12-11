import { NextResponse } from "next/server";
import { LoopSchema } from "@/lib/loop";
import { requestUser } from "@/lib/auth";
import { listLoops, saveLoop } from "@/lib/store";

export async function GET(request: Request) {
  return NextResponse.json({ loops: await listLoops(await requestUser(request)) });
}

export async function POST(request: Request) {
  const loop = LoopSchema.safeParse(await request.json().catch(() => null));
  if (!loop.success) return NextResponse.json({ error: "That is not a valid loop." }, { status: 400 });
  return NextResponse.json(await saveLoop(loop.data, await requestUser(request)), { status: 201 });
}
