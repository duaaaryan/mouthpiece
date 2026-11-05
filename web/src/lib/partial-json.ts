/**
 * Reads the finished part of JSON that is still arriving. It cuts back to the last value known
 * to be whole, so a number on its way from 7 to 76 is never read as 7, then closes what is open.
 */
export function readPartialJson(text: string): unknown {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let safeEnd = 0;
  let safeStack: string[] = [];

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") stack.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      stack.pop();
      safeEnd = i + 1;
      safeStack = [...stack];
    } else if (char === ",") {
      safeEnd = i;
      safeStack = [...stack];
    }
  }
  if (safeEnd === 0) return undefined;
  try {
    return JSON.parse(text.slice(0, safeEnd) + [...safeStack].reverse().join(""));
  } catch {
    return undefined;
  }
}

export function partialOps(text: string): unknown[] {
  const plan = readPartialJson(text) as { ops?: unknown } | undefined;
  return Array.isArray(plan?.ops) ? plan.ops : [];
}
