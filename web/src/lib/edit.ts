import type { Loop } from "./loop";
import { applyPlan, EditRejected, type EditOp } from "./ops";
import { planWithClaude, type PlanClient } from "./plan-claude";

export interface EditResult {
  loop: Loop;
  ops: EditOp[];
  explanation: string;
}

export function aiReady(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
}

/**
 * Asks Claude for a plan and applies it. A rejected plan goes back once with the reason, because
 * Claude can usually correct it. Any other failure throws, and the caller keeps its loop.
 */
export async function editLoop(loop: Loop, instruction: string, client?: PlanClient): Promise<EditResult> {
  const plan = await planWithClaude(loop, instruction, client);
  try {
    return { ...applyPlan(loop, plan.ops), explanation: plan.explanation };
  } catch (error) {
    if (!(error instanceof EditRejected)) throw error;
    const retry = await planWithClaude(loop, instruction, client, error.message);
    return { ...applyPlan(loop, retry.ops), explanation: retry.explanation };
  }
}
