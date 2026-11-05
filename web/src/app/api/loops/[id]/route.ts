import { NextResponse } from "next/server";
import { getLoop } from "@/lib/store";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const loop = await getLoop((await params).id);
  return loop ? NextResponse.json(loop) : NextResponse.json({ error: "No such loop." }, { status: 404 });
}
