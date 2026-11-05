import type { Loop } from "./loop";
import { applyPlan, EditRejected, type EditOp } from "./ops";
import { planWithClaude, type PlanClient, type TokenUsage } from "./plan-claude";

export interface EditResult {
  loop: Loop;
  ops: EditOp[];
  explanation: string;
  searches: string[];
  searchFailures: string[];
  usage: TokenUsage;
}

export function aiReady(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
}

export interface EditOptions {
  client?: PlanClient;
  onOps?: (ops: unknown[]) => void;
  onRetry?: () => void;
  onSearch?: () => void;
  model?: string;
}

/**
 * Asks Claude for a plan and applies it. A rejected plan goes back once with the reason, because
 * Claude can usually correct it. Any other failure throws, and the caller keeps its loop.
 */
export async function editLoop(loop: Loop, instruction: string, options: EditOptions = {}): Promise<EditResult> {
  const { client, onOps, onRetry, onSearch, model } = options;
  const plan = await planWithClaude(loop, instruction, { client, onOps, onSearch, model });
  try {
    return { ...applyPlan(loop, plan.ops), explanation: plan.explanation, searches: plan.searches, searchFailures: plan.searchFailures, usage: plan.usage };
  } catch (error) {
    if (!(error instanceof EditRejected)) throw error;
    onRetry?.();
    const retry = await planWithClaude(loop, instruction, { client, onOps, onSearch, model, rejection: error.message });
    return {
      ...applyPlan(loop, retry.ops),
      explanation: retry.explanation,
      searches: [...plan.searches, ...retry.searches],
      searchFailures: [...plan.searchFailures, ...retry.searchFailures],
      usage: retry.usage,
    };
  }
}
