import { NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, checkAccount, createAccount, requestUser, SESSION_COOKIE, SESSION_MAX_AGE, sessionFor } from "@/lib/auth";

const Body = z.object({ action: z.enum(["sign-in", "create"]), name: z.string().max(64), password: z.string().max(200) });

export async function GET(request: Request) {
  return NextResponse.json({ user: await requestUser(request) });
}

export async function POST(request: Request) {
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Enter a name and a password." }, { status: 400 });
  try {
    const { action, name, password } = body.data;
    const user = action === "create" ? await createAccount(name, password) : await checkAccount(name, password);
    const response = NextResponse.json({ user });
    response.cookies.set(SESSION_COOKIE, await sessionFor(user), { httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE });
    return response;
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: 401 });
    throw error;
  }
}

export async function DELETE() {
  const response = NextResponse.json({ user: null });
  response.cookies.set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
