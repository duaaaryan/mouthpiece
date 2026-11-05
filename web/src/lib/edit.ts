import type { Loop } from "./loop";
import { applyPlan, EditRejected, type EditOp } from "./ops";
import { planWithClaude, type PlanClient } from "./plan-claude";
import { planWithRules } from "./plan-rules";

export type Engine = "claude" | "rules";

export interface EditResult {
  loop: Loop;
  ops: EditOp[];
  explanation: string;
  engine: Engine;
  warning?: string;
}

export function selectedEngine(env: Record<string, string | undefined> = process.env): Engine {
  return env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN ? "claude" : "rules";
}

/**
 * Plans an edit and applies it. If Claude is unreachable the offline rules take over and the
 * reply says so. EditRejected means the plan was unsafe and the caller keeps its loop.
 */
export async function editLoop(
  loop: Loop,
  instruction: string,
  engine: Engine = selectedEngine(),
  client?: PlanClient,
): Promise<EditResult> {
  if (engine === "rules") return run(loop, planWithRules(loop, instruction), "rules");
  let plan;
  try {
    plan = await planWithClaude(loop, instruction, client);
  } catch (error) {
    if (error instanceof EditRejected) throw error;
    const detail = error instanceof Error ? error.message : "unknown error";
    return {
      ...run(loop, planWithRules(loop, instruction), "rules"),
      warning: `Claude was unavailable (${detail}), so offline rules handled this.`,
    };
  }
  return run(loop, plan, "claude");
}

function run(
  loop: Loop,
  plan: { ops: unknown; explanation: string },
  engine: Engine,
): EditResult {
  const applied = applyPlan(loop, plan.ops);
  return { ...applied, explanation: plan.explanation, engine };
}
