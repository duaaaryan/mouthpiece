import { NextResponse } from "next/server";
import { z } from "zod";
import { chordName, harmonize, romanName } from "@/lib/chords";
import { LoopSchema } from "@/lib/loop";

const Body = z.object({ loop: LoopSchema });

export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Send a loop." }, { status: 400 });
  const { loop } = body.data;
  const degrees = harmonize(loop);
  return NextResponse.json({
    degrees,
    chords: degrees.map((degree) => chordName(loop.key, degree)),
    romans: degrees.map((degree) => romanName(loop.key, degree)),
  });
}
