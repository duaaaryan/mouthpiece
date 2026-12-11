import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** Basic local accounts: scrypt-hashed passwords in a JSON file and a signed session cookie.
 * A stand-in for Supabase auth in the spec, like the loop store; swap this file, not its callers. */

const DIR = process.env.AUTH_DIR ?? path.join(process.cwd(), ".data");
const USERS = path.join(DIR, "users.json");
const SECRET_FILE = path.join(DIR, "auth-secret");
export const SESSION_COOKIE = "mp_session";
const SESSION_DAYS = 30;
const NAME = /^[a-z0-9_-]{3,24}$/;

type Users = Record<string, { salt: string; hash: string }>;

export class AuthError extends Error {}

async function readUsers(): Promise<Users> {
  try {
    return JSON.parse(await readFile(USERS, "utf8")) as Users;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function secret(): Promise<string> {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  try {
    return (await readFile(SECRET_FILE, "utf8")).trim();
  } catch {
    const made = randomBytes(32).toString("hex");
    await mkdir(DIR, { recursive: true });
    await writeFile(SECRET_FILE, made, { mode: 0o600 });
    return made;
  }
}

const hashOf = (password: string, salt: string) => scryptSync(password, salt, 64).toString("hex");

export function cleanName(raw: string): string {
  const name = raw.trim().toLowerCase();
  if (!NAME.test(name)) throw new AuthError("Use 3 to 24 letters, numbers, - or _ for your name.");
  return name;
}

export async function createAccount(rawName: string, password: string): Promise<string> {
  const name = cleanName(rawName);
  if (password.length < 8) throw new AuthError("Use a password of at least 8 characters.");
  const users = await readUsers();
  if (users[name]) throw new AuthError("That name is taken.");
  const salt = randomBytes(16).toString("hex");
  users[name] = { salt, hash: hashOf(password, salt) };
  await mkdir(DIR, { recursive: true });
  await writeFile(USERS, JSON.stringify(users, null, 2), { mode: 0o600 });
  return name;
}

export async function checkAccount(rawName: string, password: string): Promise<string> {
  const name = rawName.trim().toLowerCase();
  const user = (await readUsers())[name];
  const expected = Buffer.from(user?.hash ?? "0".repeat(128), "hex");
  const given = Buffer.from(hashOf(password, user?.salt ?? "no-user"), "hex");
  if (!user || !timingSafeEqual(expected, given)) throw new AuthError("That name and password do not match.");
  return name;
}

async function sign(value: string): Promise<string> {
  return createHmac("sha256", await secret()).update(value).digest("hex");
}

export async function sessionFor(name: string, now = Date.now()): Promise<string> {
  const value = `${name}.${now + SESSION_DAYS * 86_400_000}`;
  return `${value}.${await sign(value)}`;
}

/** The signed-in name from a session cookie, or null when it is missing, forged or expired. */
export async function nameFromSession(token: string | undefined, now = Date.now()): Promise<string | null> {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3) return null;
  const [name, expires, signature] = parts;
  const expected = Buffer.from(await sign(`${name}.${expires}`), "hex");
  const given = Buffer.from(signature, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Number(expires) > now && NAME.test(name) ? name : null;
}

export function cookieValue(request: Request, cookie = SESSION_COOKIE): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  return header.split(/;\s*/).find((part) => part.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
}

export async function requestUser(request: Request): Promise<string | null> {
  return nameFromSession(cookieValue(request));
}

export const SESSION_MAX_AGE = SESSION_DAYS * 86_400;
