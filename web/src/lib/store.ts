import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Loop } from "./loop";

/** Local JSON stand-in for the Supabase table in the spec. Swap this file, not its callers. */
const FILE = process.env.LOOP_STORE_FILE ?? path.join(process.cwd(), ".data", "loops.json");

/** Signed-in people get their own file; signed out uses the shared one, as before accounts. */
function fileFor(owner?: string | null): string {
  return owner ? path.join(path.dirname(FILE), `loops-${owner}.json`) : FILE;
}

async function readAll(owner?: string | null): Promise<Loop[]> {
  try {
    return JSON.parse(await readFile(fileFor(owner), "utf8")) as Loop[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function listLoops(owner?: string | null): Promise<Loop[]> {
  const loops = await readAll(owner);
  return loops.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

export async function getLoop(id: string, owner?: string | null): Promise<Loop | undefined> {
  return (await readAll(owner)).find((loop) => loop.id === id);
}

export async function saveLoop(loop: Loop, owner?: string | null): Promise<Loop> {
  const saved = {
    ...loop,
    id: loop.id ?? randomUUID(),
    createdAt: loop.createdAt ?? new Date().toISOString(),
  };
  const others = (await readAll(owner)).filter((existing) => existing.id !== saved.id);
  await mkdir(path.dirname(FILE), { recursive: true });
  await writeFile(fileFor(owner), JSON.stringify([...others, saved], null, 2));
  return saved;
}
