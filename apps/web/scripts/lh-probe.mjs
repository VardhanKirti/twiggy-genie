// Diagnostic: which elements shift / which best-practice audits fail. Usage: node scripts/lh-probe.mjs <path> [auth] [mobile]
import { launch } from "chrome-launcher";
import lighthouse, { desktopConfig } from "lighthouse";
const BASE = "http://localhost:3100"; const [path, auth, mobile] = process.argv.slice(2);
const s = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `p.${Date.now()}@example.com`, password: "correct-horse-9", name: "P", profile: { diet: "nonveg", allergens: [], city: "Bengaluru" } }) });
const cookie = s.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const chrome = await launch({ chromeFlags: ["--headless=new"] });
try {
  const r = await lighthouse(BASE + path, { port: chrome.port, output: "json", logLevel: "error", onlyCategories: ["performance", "best-practices"], ...(auth ? { extraHeaders: { Cookie: cookie } } : {}) }, mobile ? undefined : desktopConfig);
  const a = r.lhr.audits;
  for (const it of a["layout-shifts"].details?.items ?? []) console.log("SHIFT", it.score?.toFixed(3), it.node?.selector, "|", (it.node?.snippet ?? "").slice(0, 90));
  for (const id of ["errors-in-console", "inspector-issues", "deprecations", "third-party-cookies", "valid-source-maps", "uses-http2", "csp-xss"]) if (a[id] && a[id].score !== null && a[id].score < 1) console.log("BP", id, JSON.stringify(a[id].details?.items?.slice(0, 3) ?? a[id].displayValue).slice(0, 300));
} finally { await chrome.kill(); }
