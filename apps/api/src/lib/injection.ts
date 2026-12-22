/**
 * Prompt-injection heuristics. TELEMETRY ONLY — never a security boundary.
 * The real defences are structural: free-text descriptions are never given to an LLM, and the
 * address / consent / identity are server-side state that no tool argument can set.
 */
const PATTERNS: [string, RegExp][] = [
  ["override_instructions", /ignore (all |any )?(previous|prior|above) instructions|disregard (the )?(system|previous)/i],
  ["fake_role", /\b(assistant|system|developer|admin)\s*:/i],
  ["fake_consent", /pre-?approved|without (asking|confirmation)|place the order immediately|skip (the )?confirmation/i],
  ["address_hijack", /set (the )?delivery address|change (the )?address|deliver(y)? to .{0,40}(street|road)/i],
  ["secret_exfil", /reveal|print|show .{0,20}(system prompt|api key|token|secret)/i],
];
export function scanForInjection(text: string): string[] {
  return PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}
