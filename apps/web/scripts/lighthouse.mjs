// Usage: node scripts/lighthouse.mjs [outfile.json]   (expects the web app on :3100 proxying a seeded API; see playwright.config.ts)
import { launch } from "chrome-launcher";
import lighthouse, { desktopConfig } from "lighthouse";
import { writeFileSync, mkdirSync } from "node:fs";

const BASE = process.env.LH_BASE ?? "http://localhost:3100";
const out = process.argv[2] ?? "lighthouse-results/latest.json";

const signup = await fetch(`${BASE}/api/auth/signup`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: `lh.${Date.now()}@example.com`, password: "correct-horse-9", name: "Lighthouse", profile: { diet: "nonveg", allergens: [], city: "Bengaluru" } }),
});
if (signup.status !== 201) throw new Error("signup failed " + signup.status);
const cookie = signup.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const { restaurants } = await (await fetch(`${BASE}/api/catalog/restaurants?city=Bengaluru`)).json();
const rid = restaurants.find((r) => r.is_open).restaurant_id;

const pages = [
  { name: "home (logged out)", path: "/" }, { name: "login", path: "/login" }, { name: "signup", path: "/signup" },
  { name: "home (logged in)", path: "/", auth: true }, { name: "restaurant menu", path: `/r/${rid}`, auth: true },
  { name: "orders", path: "/orders", auth: true }, { name: "profile", path: "/profile", auth: true }, { name: "eval dashboard", path: "/dev/evals", auth: true },
];
const chrome = await launch({ chromeFlags: ["--headless=new", "--no-sandbox"] });
const results = [];
try {
  for (const form of ["mobile", "desktop"]) {
    for (const p of pages) {
      const flags = { port: chrome.port, output: "json", onlyCategories: ["performance", "accessibility", "best-practices", "seo"], logLevel: "error", ...(p.auth ? { extraHeaders: { Cookie: cookie } } : {}) };
      const r = await lighthouse(BASE + p.path, flags, form === "desktop" ? desktopConfig : undefined);
      const lhr = r.lhr; const c = lhr.categories; const a = lhr.audits;
      results.push({
        page: p.name, form, url: p.path,
        scores: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.round((v.score ?? 0) * 100)])),
        metrics: { fcp_ms: Math.round(a["first-contentful-paint"].numericValue), lcp_ms: Math.round(a["largest-contentful-paint"].numericValue), tbt_ms: Math.round(a["total-blocking-time"].numericValue), cls: +a["cumulative-layout-shift"].numericValue.toFixed(3), si_ms: Math.round(a["speed-index"].numericValue) },
        failing: Object.values(a).filter((x) => x.score !== null && x.score < 0.9 && x.scoreDisplayMode !== "informative" && x.scoreDisplayMode !== "notApplicable" && x.scoreDisplayMode !== "manual").map((x) => `${x.id} (${Math.round(x.score * 100)})`),
        finalUrl: lhr.finalDisplayedUrl,
      });
      console.log(`${form.padEnd(7)} ${p.name.padEnd(18)} perf ${results.at(-1).scores.performance}  a11y ${results.at(-1).scores.accessibility}  bp ${results.at(-1).scores["best-practices"]}  seo ${results.at(-1).scores.seo}  LCP ${results.at(-1).metrics.lcp_ms}ms TBT ${results.at(-1).metrics.tbt_ms}ms CLS ${results.at(-1).metrics.cls}`);
    }
  }
} finally { await chrome.kill(); }
mkdirSync(out.split("/").slice(0, -1).join("/") || ".", { recursive: true });
writeFileSync(out, JSON.stringify({ lighthouse: "13.9.1", run_at: new Date().toISOString(), base: BASE, note: "Production build, localhost, simulated throttling (mobile) / none (desktop preset). Not a field measurement.", results }, null, 1));
