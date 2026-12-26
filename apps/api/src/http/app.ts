import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { sha256 } from "../lib/ids.js";
import { z } from "zod";
import { sql, eq } from "drizzle-orm";
import { restaurants, users } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { scanForInjection } from "../lib/injection.js";
import { isTerminal } from "../lib/lifecycle.js";
import { OPS, opByName, resetCartLimits } from "../ops.js";
import { createMcpServer, execute, normalizeArgs } from "../mcp/server.js";
import { runRedTeam } from "../redteam.js";
import {
  DEMO_EMAIL, ProfileInput, SignupInput, createEvalUser, createSession, destroySession, bearerKind, login, parseEvalTokenInput, signup, userFromBearer, userFromSession,
} from "../services/auth.js";
import { approveOrder, pendingApprovals } from "../services/approvals.js";
import { eventsSince, getOrder } from "../services/orders.js";
import { getProfile, publicProfile, updateProfile } from "../services/profile.js";
import { PreferencePatch, getPreferences, resetPreferences, updatePreferences } from "../services/preferences.js";
import { evalRuns, loadEvalArtifact } from "./evals-route.js";
import { RESOURCE_METADATA_PATH, registerOAuthRoutes } from "./oauth-routes.js";
import { activeGroup, shareCart, cancelGroup, createGroup, listGroups, finalizeGroup, getGroup, groupMenu, joinGroup, leaveGroup, previewJoin, removeMember, rotateLink, setItem, setLocked } from "../services/groups.js";
import { mealMenu, openMeteo, recommendNow, type WeatherProvider } from "../services/recommendations.js";
import { getHistory, runTurn, type GenieDeps } from "../agent/genie.js";
import { buildOpenApi, toOpenApiPath } from "./openapi.js";

/** Strip a trailing slash and lower-case scheme/host so "https://App.example.com/" equals "https://app.example.com". */
export function normOrigin(v: string): string { try { return new URL(v).origin.toLowerCase(); } catch { return v.trim().replace(/\/+$/, "").toLowerCase(); } }

/**
 * Is this browser Origin allowed to make a state-changing call with the session cookie?
 * Yes when it is the configured web/API origin, an explicitly allowed origin, or the very host the request was proxied through
 * (so a Codespace, preview URL or custom domain in front of the web proxy works without a second setting).
 * Defence in depth only: the cookie is SameSite=Lax, the CSRF header forces a CORS preflight, and CORS allows only the configured origin.
 */
export function originAllowed(origin: string | undefined, o: { webOrigin: string; publicBaseUrl: string; allowedOrigins?: string[] }, forwardedHost?: string | string[]): boolean {
  if (!origin) return true; // non-browser client: the CSRF header and cookie rules still apply
  const got = normOrigin(origin);
  if ([o.webOrigin, o.publicBaseUrl, ...(o.allowedOrigins ?? [])].some((x) => normOrigin(x) === got)) return true;
  const fh = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost)?.split(",")[0]?.trim().toLowerCase();
  try { return !!fh && new URL(origin).host.toLowerCase() === fh; } catch { return false; }
}

export interface AppOptions { ctx: Ctx; webOrigin: string; allowedOrigins?: string[]; publicBaseUrl: string; production: boolean; logger?: boolean; genie?: GenieDeps; weather?: WeatherProvider; rateLimitMax?: number }
const COOKIE = "tg_session";

declare module "fastify" { interface FastifyInstance { routeTable: string[] } }

export async function buildApp(o: AppOptions) {
  const { ctx } = o;
  const app = Fastify({
    bodyLimit: 64 * 1024,
    trustProxy: true,
    genReqId: (req) => (typeof req.headers["x-correlation-id"] === "string" && /^[\w-]{6,64}$/.test(req.headers["x-correlation-id"]) ? req.headers["x-correlation-id"] : randomUUID()),
    logger: o.logger === false ? false : { level: "info", redact: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']"] },
  });
  // Route table for the OpenAPI drift test (documented vs registered).
  const routeTable: string[] = [];
  app.addHook("onRoute", (r) => { for (const m of ([] as string[]).concat(r.method as string | string[])) if (m !== "HEAD" && m !== "OPTIONS") routeTable.push(`${m} ${toOpenApiPath(r.url)}`); });
  app.decorate("routeTable", routeTable);
  await app.register(cors, { origin: [o.webOrigin, ...(o.allowedOrigins ?? [])], credentials: true, allowedHeaders: ["content-type", "authorization", "x-twiggy-csrf", "x-correlation-id", "last-event-id", "mcp-session-id", "mcp-protocol-version"], exposedHeaders: ["mcp-session-id"] });
  await app.register(cookie);
  await app.register(rateLimit, { global: true, max: o.rateLimitMax ?? 1200, timeWindow: "1 minute" });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof AppError) return reply.status(err.httpStatus).send({ error: { ...err.toJSON(), correlation_id: req.id } });
    if (err instanceof z.ZodError) return reply.status(400).send({ error: { code: "VALIDATION_ERROR", message: "Invalid input.", details: { issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, correlation_id: req.id } });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: { code: e.statusCode === 429 ? "RATE_LIMITED" : "VALIDATION_ERROR", message: e.message ?? "Bad request.", details: {}, correlation_id: req.id } });
    req.log.error({ err: e.message }, "unhandled");
    return reply.status(500).send({ error: { code: "INTERNAL", message: "Internal error.", details: {}, correlation_id: req.id } });
  });

  /** Identity comes ONLY from here. Bearer first; cookie sessions require CSRF protection on writes. */
  async function authenticate(req: FastifyRequest, opts: { allowCookie: boolean; allowBearer?: boolean }): Promise<string> {
    const h = req.headers.authorization;
    if (h?.startsWith("Bearer ") && opts.allowBearer !== false) {
      const uid = await userFromBearer(ctx, h.slice(7).trim());
      if (uid) return uid;
      throw new AppError("UNAUTHENTICATED", "Invalid or expired bearer token.", {}, 401);
    }
    const c = req.cookies[COOKIE];
    if (opts.allowCookie && c) {
      const uid = await userFromSession(ctx, c);
      if (uid) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          const origin = req.headers.origin;
          if (req.headers["x-twiggy-csrf"] !== "1" || !originAllowed(origin, o, req.headers["x-forwarded-host"]))
            throw new AppError("FORBIDDEN", "CSRF check failed.", {}, 403);
        }
        return uid;
      }
    }
    throw new AppError("UNAUTHENTICATED", "Authentication required.", {}, 401);
  }

  const setSession = async (reply: FastifyReply, userId: string) => {
    const s = await createSession(ctx, userId);
    reply.setCookie(COOKIE, s.cookie, { httpOnly: true, sameSite: "lax", secure: o.production, path: "/", expires: s.expiresAt });
  };

  // ---- health ----
  app.get("/", async () => ({
    name: "Twiggy Genie API", status: "ok",
    mcp: { endpoint: `${o.publicBaseUrl.replace(/\/+$/, "")}/mcp`, transport: "Streamable HTTP", auth: "Authorization: Bearer <token>" },
    get_a_test_token: { method: "POST", path: "/api/eval/token", body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }, returns: { token: "..." } },
    docs: { openapi: "/openapi.json", health: "/health", ready: "/ready" },
    note: "Demo platform: delivery and payment are simulated.",
  }));
  app.get("/health", async () => ({ status: "ok" }));
  const openApiDoc = buildOpenApi({ publicBaseUrl: o.publicBaseUrl });
  app.get("/openapi.json", async () => openApiDoc);
  app.get("/ready", async (_req, reply) => {
    try { await ctx.db.execute(sql`select 1`); const [r] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(restaurants); return { status: r!.n > 0 ? "ready" : "unseeded", restaurants: r!.n }; }
    catch { return reply.status(503).send({ status: "unavailable" }); }
  });

  // ---- required evaluation contract ----
  app.post("/api/eval/token", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = parseEvalTokenInput(req.body ?? {});
    const token = await createEvalUser(ctx, body);
    return reply.status(200).send({ token });
  });

  // ---- live "try to break it": fixed attacks on throwaway accounts, so it needs no sign-in ----
  app.post("/api/redteam", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async () => runRedTeam(ctx));

  // ---- OAuth sign-in for MCP clients (Claude, ChatGPT): connect with just the /mcp URL ----
  const issuer = o.publicBaseUrl.replace(/\/+$/, "");
  await registerOAuthRoutes(app, { ctx, issuer, webOrigin: o.webOrigin, sessionUser: (req) => authenticate(req, { allowCookie: true, allowBearer: false }) });

  // Only clients that negotiate a form need a session for server-to-client requests.
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; tokenHash: string; timer: NodeJS.Timeout }>();
  app.addHook("onClose", async () => {
    for (const session of sessions.values()) await session.transport.close();
  });
  app.route({ method: ["GET", "DELETE", "POST"], url: "/mcp", handler: async (req, reply) => {
    const sessionId = req.headers["mcp-session-id"];
    if (req.method !== "POST" && !sessionId)
      return reply.status(405).header("Allow", "POST").send({ jsonrpc: "2.0", error: { code: -32001, message: "Use POST to initialize a session." }, id: null });
    const h = req.headers.authorization;
    const uid = h?.startsWith("Bearer ") ? await userFromBearer(ctx, h.slice(7).trim(), { oauth: true }) : null;
    // The challenge tells an OAuth client where to start: its protected-resource metadata.
    const challenge = `Bearer realm="twiggy-mcp", resource_metadata="${issuer}${RESOURCE_METADATA_PATH}"${h ? ', error="invalid_token"' : ""}`;
    if (!uid) return reply.status(401).header("WWW-Authenticate", challenge).send({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized: provide a valid bearer token." }, id: null });
    for (const m of [req.body].flat() as { method?: string; params?: { name?: string; arguments?: unknown } }[]) {
      const op = m?.method === "tools/call" ? opByName(String(m.params?.name)) : undefined;
      if (!op) continue;
      const n = normalizeArgs(op, m.params!.arguments);
      if (!n.error) m.params!.arguments = n.args; // otherwise leave it: execute() reports the same error as a tool result
    }
    const tokenHash = sha256(h!.slice(7).trim());
    if (sessionId) {
      const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
      if (!session || session.tokenHash !== tokenHash)
        return reply.status(404).send({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unknown session." } });
      session.timer.refresh();
      reply.hijack();
      return session.transport.handleRequest(req.raw, reply.raw, req.body);
    }
    const kind = await bearerKind(ctx, h!.slice(7).trim());
    const init = req.body as { method?: string; params?: { capabilities?: { elicitation?: { form?: unknown } } } };
    const form = kind === "eval" && init?.method === "initialize" && !!init.params?.capabilities?.elicitation?.form;
    if (form && sessions.size >= 256) return reply.status(503).send({ error: { code: "RATE_LIMITED", message: "Too many active sessions." } });
    const external = kind === "user" || kind === "oauth";
    const toolCtx: Ctx = external ? { ...ctx, approvalUrl: `${o.webOrigin.replace(/\/$/, "")}/approve` }
      : kind === "eval" ? { ...ctx, mcpApproval: form ? "form" : "challenge" } : ctx;
    const server = createMcpServer(toolCtx, { userId: uid, correlationId: req.id, channel: kind === "agent" ? "agent" : "mcp" });
    const transport = new StreamableHTTPServerTransport({
      ...(form ? { sessionIdGenerator: randomUUID } : {}),
      enableJsonResponse: !form,
      onsessioninitialized: id => {
        const timer = setTimeout(() => { void transport.close(); }, 5 * 60_000).unref();
        sessions.set(id, { transport, tokenHash, timer });
      },
    });
    server.server.onclose = () => {
      if (transport.sessionId) {
        clearTimeout(sessions.get(transport.sessionId)?.timer);
        sessions.delete(transport.sessionId);
      }
    };
    reply.hijack();
    if (!form) reply.raw.on("close", () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  } });

  // ---- approvals: browser session only, so an assistant's token can never approve its own order ----
  app.get("/api/approvals", async (req) => pendingApprovals(ctx, await authenticate(req, { allowCookie: true, allowBearer: false })));
  app.post("/api/approvals/:id", async (req) => approveOrder(ctx, await authenticate(req, { allowCookie: true, allowBearer: false }), (req.params as { id: string }).id));

  // ---- auth ----
  app.post("/api/auth/signup", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const uid = await signup(ctx, SignupInput.parse(req.body));
    await setSession(reply, uid);
    return reply.status(201).send({ user_id: uid, profile: publicProfile(await getProfile(ctx.db, uid)) });
  });
  const failedLogins = new Map<string, { n: number; until: number }>();
  app.post("/api/auth/login", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = z.object({ email: z.string().email(), password: z.string().min(1).max(128) }).strict().parse(req.body);
    // The address limit above can be dodged by faking X-Forwarded-For, so failed guesses are also counted per account.
    // A failed public demo login must not lock out unrelated visitors.
    const address = b.email.toLowerCase();
    const key = address === DEMO_EMAIL ? `${address}:${req.ip}` : address;
    const now = ctx.now().getTime(), seen = failedLogins.get(key);
    const failed = seen && seen.until > now ? seen : { n: 0, until: now + 15 * 60_000 };
    if (failed.n >= 10) throw new AppError("RATE_LIMITED", "Too many failed sign-ins for this account. Try again in a few minutes.", {}, 429);
    const uid = await login(ctx, b.email, b.password).catch((e) => {
      if (failedLogins.size >= 10_000) failedLogins.delete(failedLogins.keys().next().value!);
      failedLogins.set(key, { ...failed, n: failed.n + 1 });
      throw e;
    });
    failedLogins.delete(key);
    await setSession(reply, uid);
    return { user_id: uid, profile: publicProfile(await getProfile(ctx.db, uid)) };
  });
  app.post("/api/auth/logout", async (req, reply) => {
    const c = req.cookies[COOKIE];
    if (c) await destroySession(ctx, c);
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });
  app.get("/api/auth/me", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    return { user_id: uid, profile: publicProfile(await getProfile(ctx.db, uid)) };
  });
  /** Anonymous-friendly session probe: always 200, so a logged-out page load doesn't log a console error. */
  app.get("/api/auth/session", async (req) => {
    try { const uid = await authenticate(req, { allowCookie: true });
      const [[u], profile] = await Promise.all([ctx.db.select({ name: users.name }).from(users).where(eq(users.id, uid)), getProfile(ctx.db, uid)]);
      return { user_id: uid, name: u?.name ?? null, profile: publicProfile(profile) }; }
    catch (e) { if (e instanceof AppError && e.code === "UNAUTHENTICATED") return { user_id: null, profile: null }; throw e; }
  });
  app.get("/api/profile", async (req) => publicProfile(await getProfile(ctx.db, await authenticate(req, { allowCookie: true }))));
  app.patch("/api/profile", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    const patch = ProfileInput.partial().extend({ allergens: ProfileInput.shape.allergens.removeDefault().optional() }).parse(req.body);
    return publicProfile(await updateProfile(ctx, uid, patch));
  });

  // ---- G2 preference memory: explicit controls + inference from real orders only ----
  app.get("/api/preferences", async (req) => getPreferences(ctx, await authenticate(req, { allowCookie: true })));
  app.patch("/api/preferences", async (req) => updatePreferences(ctx, await authenticate(req, { allowCookie: true }), PreferencePatch.parse(req.body ?? {})));
  app.delete("/api/preferences", async (req) => resetPreferences(ctx, await authenticate(req, { allowCookie: true })));

  // ---- engineering dashboard data: the stored artifacts of real eval runs, or 404 (never fabricated) ----
  app.get("/api/evals/latest", async (req, reply) => {
    const which = z.object({ run: z.enum(Object.keys(evalRuns) as (keyof typeof evalRuns)[]).default("latest") }).parse(req.query).run;
    const a = loadEvalArtifact(which);
    if (!a) return reply.status(404).send({ error: { code: "NOT_FOUND", message: "No evaluation run has been recorded yet.", details: {}, correlation_id: req.id } });
    return a;
  });

  // ---- bonus: time-of-day + weather-aware picks (policy-filtered; re-rank only) ----
  const weather = o.weather ?? openMeteo();
  app.get("/api/recommendations/now", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    const q = z.object({ limit: z.coerce.number().int().min(1).max(20).optional() }).parse(req.query);
    return recommendNow(ctx, uid, { weather }, q.limit ? { limit: q.limit } : {});
  });

  app.get("/api/recommendations/meals", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    const q = z.object({ period: z.enum(["breakfast", "lunch", "snacks", "dinner", "late_night"]).optional() }).strict().parse(req.query);
    return mealMenu(ctx, uid, { weather }, q.period ? { period: q.period } : {});
  });

  // ---- bonus: group ordering. Membership is the only authorisation; the join token only lets an account ask to join. ----
  const gid = (req: FastifyRequest) => z.string().regex(/^grp_[\w-]{6,20}$/).parse((req.params as { id: string }).id);
  const token = (req: FastifyRequest) => z.string().regex(/^grp_[\w-]{20,60}$/).parse((req.params as { token: string }).token);
  app.post("/api/groups", async (req, reply) => {
    const uid = await authenticate(req, { allowCookie: true });
    const b = z.object({ restaurant_id: z.string().regex(/^R\d{3}$/) }).strict().parse(req.body ?? {});
    return reply.status(201).send(await createGroup(ctx, uid, b.restaurant_id));
  });
  app.post("/api/groups/from-cart", async (req, reply) => reply.status(201).send(await shareCart(ctx, await authenticate(req, { allowCookie: true }))));
  app.get("/api/groups/active", async (req) => activeGroup(ctx, await authenticate(req, { allowCookie: true })));
  // ---- live group board over SSE (members only). Sends a signal when anything changes; the client re-reads the board it is allowed to see. ----
  app.get("/api/groups/:id/stream", async (req, reply) => {
    const uid = await authenticate(req, { allowCookie: true });
    const id = gid(req);
    let board = await getGroup(ctx, uid, id); // membership check before the stream opens
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": o.webOrigin, "Access-Control-Allow-Credentials": "true" });
    let last = "", beat = 0, closed = false, busy = false;
    const push = () => {
      const now = JSON.stringify(board);
      if (now !== last) { last = now; res.write("event: group\ndata: {}\n\n"); } else if (++beat % 15 === 0) res.write(": keepalive\n\n");
      return ["placed", "cancelled", "expired"].includes(board.status);
    };
    const end = () => { res.write("event: end\ndata: {}\n\n"); res.end(); };
    if (push()) return end();
    const iv = setInterval(async () => {
      if (closed || busy) return; busy = true;
      try { board = await getGroup(ctx, uid, id); if (push()) { clearInterval(iv); end(); } }
      catch { clearInterval(iv); end(); } // removed from the group
      finally { busy = false; }
    }, 1000);
    req.raw.on("close", () => { closed = true; clearInterval(iv); });
  });
  app.get("/api/groups", async (req) => listGroups(ctx, await authenticate(req, { allowCookie: true })));
  app.get("/api/groups/join/:token", async (req) => previewJoin(ctx, await authenticate(req, { allowCookie: true }), token(req)));
  app.post("/api/groups/join/:token", async (req) => joinGroup(ctx, await authenticate(req, { allowCookie: true }), token(req)));
  app.get("/api/groups/:id", async (req) => getGroup(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.get("/api/groups/:id/menu", async (req) => groupMenu(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.put("/api/groups/:id/items", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    const b = z.object({ dish_id: z.string().regex(/^D\d{4}$/), quantity: z.number().int() }).strict().parse(req.body ?? {});
    return setItem(ctx, uid, gid(req), b.dish_id, b.quantity);
  });
  app.post("/api/groups/:id/lock", async (req) => setLocked(ctx, await authenticate(req, { allowCookie: true }), gid(req), true));
  app.post("/api/groups/:id/unlock", async (req) => setLocked(ctx, await authenticate(req, { allowCookie: true }), gid(req), false));
  app.post("/api/groups/:id/rotate-link", async (req) => rotateLink(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.post("/api/groups/:id/finalize", async (req) => finalizeGroup(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.post("/api/groups/:id/cancel", async (req) => cancelGroup(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.post("/api/groups/:id/leave", async (req) => leaveGroup(ctx, await authenticate(req, { allowCookie: true }), gid(req)));
  app.delete("/api/groups/:id/members/:uid", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    return removeMember(ctx, uid, gid(req), z.string().max(40).parse((req.params as { uid: string }).uid));
  });

  // ---- tool bridge for the web UI: same operations, same policy, same audit as MCP ----
  app.get("/api/tools", async () => ({ tools: OPS.map((t) => ({ name: t.name, title: t.title, kind: t.kind })) }));
  app.post("/api/tools/:name", async (req, reply) => {
    const name = (req.params as { name: string }).name;
    const reset = name === resetCartLimits.name;
    const uid = await authenticate(req, { allowCookie: true, allowBearer: !reset });
    const op = reset ? resetCartLimits : opByName(name);
    if (!op) throw new AppError("NOT_FOUND", "Unknown tool.", {}, 404);
    const n = normalizeArgs(op, req.body ?? {});
    if (n.error) throw n.error;
    const args = z.object(op.input).parse(n.args);
    const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7).trim() : undefined;
    const toolCtx: Ctx = !bearer ? ctx : await bearerKind(ctx, bearer) === "eval"
      ? { ...ctx, mcpApproval: "challenge" }
      : { ...ctx, approvalUrl: `${o.webOrigin.replace(/\/$/, "")}/approve` };
    const r = await execute(toolCtx, op, { userId: uid, correlationId: req.id, channel: "web" }, args);
    if (r.ok) return r.data;
    return reply.status(r.status).send({ error: { ...r.error, correlation_id: req.id } });
  });

  // ---- public catalogue for browsing (descriptions are untrusted: escaped by the UI, flagged here) ----
  app.get("/api/catalog/restaurants", async (req, reply) => {
    // Public data that is seeded once and identical for everyone, so the CDN may answer it without waking this server.
    reply.header("Vercel-CDN-Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
    const q = z.object({ city: z.string().optional() }).parse(req.query);
    const rows = await ctx.db.select().from(restaurants).where(q.city ? eq(restaurants.city, q.city) : undefined);
    return { restaurants: rows.map((r) => ({
      restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand, is_open: r.isOpen,
      description: r.description, description_flagged: scanForInjection(r.description).length > 0,
    })) };
  });

  // ---- Genie chat: SSE stream of route / tool / text / card events. Identity from auth only. ----
  app.post("/api/genie/chat", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const uid = await authenticate(req, { allowCookie: true });
    const body = z.object({
      conversation_id: z.string().max(60).optional(), message: z.string().max(1500).optional(),
      action: z.enum(["approve", "decline"]).optional(), review_turn_id: z.string().min(1).max(60).optional(),
    }).strict().refine(b => !b.action || (!!b.review_turn_id && !b.message), "An approval action requires its review turn and no message.").parse(req.body ?? {});
    if (!o.genie) throw new AppError("INTERNAL", "Genie is not configured.", {}, 503);
    if (!body.message?.trim() && !body.action) throw new AppError("VALIDATION_ERROR", "Provide a message or an action.");
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": o.webOrigin, "Access-Control-Allow-Credentials": "true" });
    const send = (e: { type: string }) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };
    try {
      // A dropped client never aborts the turn: it always completes and persists, so state cannot be left half-written.
      await runTurn(o.genie, uid, { conversationId: body.conversation_id, message: body.message, action: body.action, reviewTurnId: body.review_turn_id }, send);
    } catch (e) {
      send({ type: "error", ...(e instanceof AppError ? { code: e.code, message: e.message } : { code: "AGENT_ERROR", message: "The request was interrupted. Check your cart and order history before retrying." }) } as never);
    }
    res.end();
  });
  app.get("/api/genie/conversations/:id", async (req) => {
    const uid = await authenticate(req, { allowCookie: true });
    return { messages: await getHistory(ctx, uid, (req.params as { id: string }).id) };
  });

  // ---- live order tracking over SSE (owner-only, resumable via Last-Event-ID) ----
  app.get("/api/orders/:id/stream", async (req, reply) => {
    const uid = await authenticate(req, { allowCookie: true });
    const orderId = (req.params as { id: string }).id;
    await getOrder(ctx, uid, orderId); // ownership check (throws NOT_FOUND for others)
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": o.webOrigin, "Access-Control-Allow-Credentials": "true" });
    let last = Number(req.headers["last-event-id"] ?? 0) || 0;
    let closed = false;
    req.raw.on("close", () => { closed = true; });
    const tick = async () => {
      try {
        const view = await getOrder(ctx, uid, orderId); // also settles overdue transitions
        for (const e of await eventsSince(ctx.db, uid, orderId, last)) {
          last = e.seq;
          res.write(`id: ${e.seq}\nevent: status\ndata: ${JSON.stringify({ order_id: orderId, status: e.status, at: e.at.toISOString(), minutes_remaining: view.minutes_remaining })}\n\n`);
        }
        if (isTerminal(view.status)) { res.write("event: end\ndata: {}\n\n"); return true; }
        res.write(": keepalive\n\n");
      } catch { return true; }
      return false;
    };
    if (await tick()) return res.end();
    const iv = setInterval(async () => { if (closed || (await tick())) { clearInterval(iv); res.end(); } }, Math.max(500, 1000 / Math.min(ctx.simSpeed, 4)));
    req.raw.on("close", () => clearInterval(iv));
  });

  return app;
}
