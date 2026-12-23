// Keep-alive for the free Render API. Cloudflare runs this every 5 minutes (Cron Trigger "*/5 * * * *").
// It calls GET /health, which does not touch the database, so the Neon database can still sleep between visitors.
// Render's free web services spin down after 15 minutes without inbound traffic; a request every 5 minutes prevents that.
// Setup: see DEPLOY.md, "Portfolio mode". API_URL is a plain-text variable of the Worker (default below).
const DEFAULT_API_URL = "https://twiggy-api-7oay.onrender.com";

async function ping(env) {
  const url = `${(env.API_URL || DEFAULT_API_URL).replace(/\/+$/, "")}/health`;
  const started = Date.now();
  // A sleeping instance needs about a minute to wake, so allow up to 90 s and retry once.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000), headers: { "user-agent": "twiggy-keepalive" } });
      const body = await res.text();
      console.log(JSON.stringify({ attempt, url, status: res.status, ms: Date.now() - started, body: body.slice(0, 80) }));
      if (res.ok) return { ok: true, status: res.status, ms: Date.now() - started };
    } catch (e) {
      console.log(JSON.stringify({ attempt, url, error: String(e), ms: Date.now() - started }));
    }
  }
  return { ok: false, ms: Date.now() - started };
}

export default {
  async scheduled(_event, env, ctx) { ctx.waitUntil(ping(env)); },
  // Open the Worker's own address in a browser to run one ping by hand and see the result.
  async fetch(_request, env) {
    const r = await ping(env);
    return new Response(JSON.stringify(r), { status: r.ok ? 200 : 502, headers: { "content-type": "application/json" } });
  },
};
