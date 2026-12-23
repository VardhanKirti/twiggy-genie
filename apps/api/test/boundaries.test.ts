import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../src");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []; });
const importsOf = (file: string) => [...readFileSync(file, "utf8").matchAll(/(?:import|export)[^'"]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]!);

describe("architecture boundary: the commerce and MCP surface never depends on a language model", () => {
  // These are exactly what an external grader's MCP client, the evaluation-token endpoint and the web UI's tool bridge execute.
  const commerce = [...files(path.join(SRC, "services")), ...files(path.join(SRC, "mcp")), ...files(path.join(SRC, "lib")), path.join(SRC, "ops.ts")];
  const LLM_PKGS = /^(ai|@ai-sdk\/.*|@openrouter\/.*|@anthropic-ai\/.*|openai|groq-sdk|@google\/generative-ai|@google\/genai)$/;

  it("imports nothing from the agent layer and no LLM SDK", () => {
    const bad: string[] = [];
    for (const f of commerce) for (const spec of importsOf(f)) {
      if (/(^|\/)agent\//.test(spec) || LLM_PKGS.test(spec)) bad.push(`${path.relative(SRC, f)} -> ${spec}`);
    }
    expect(bad).toEqual([]);
  });
  it("covers a meaningful set of files (the scan itself is not vacuous)", () => { expect(commerce.length).toBeGreaterThan(12); });
  it("only the Genie chat route reaches the agent from the HTTP layer", () => {
    const app = readFileSync(path.join(SRC, "http/app.ts"), "utf8");
    const uses = [...app.matchAll(/runTurn\(/g)].length;
    expect(uses).toBe(1);
    expect(app).toMatch(/app\.post\("\/api\/genie\/chat"[\s\S]{0,1500}runTurn\(/);
  });
});
