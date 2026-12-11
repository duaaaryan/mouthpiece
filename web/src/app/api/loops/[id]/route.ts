import { NextResponse } from "next/server";
import { requestUser } from "@/lib/auth";
import { getLoop } from "@/lib/store";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const loop = await getLoop((await params).id, await requestUser(request));
  return loop ? NextResponse.json(loop) : NextResponse.json({ error: "No such loop." }, { status: 404 });
}
