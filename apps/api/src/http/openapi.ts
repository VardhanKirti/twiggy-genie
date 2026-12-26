import { z } from "zod";
import { ERROR_CODES } from "../lib/errors.js";
import { OPS } from "../ops.js";
import { EvalTokenInput, SignupInput } from "../services/auth.js";
import { PreferencePatch } from "../services/preferences.js";

/**
 * OpenAPI 3.1 description of the HTTP surface. Tool schemas are generated from the operation registry (`ops.ts`), the single source of
 * truth shared with MCP, so they cannot drift. Everything else is the route table below; `test/openapi.test.ts` fails if a registered
 * route is missing here (or documented but not registered).
 */
type Auth = "none" | "session" | "bearer";
interface Route { m: "get" | "post" | "put" | "patch" | "delete"; p: string; tag: string; sum: string; auth: Auth; body?: z.ZodType | object; ok?: string; sse?: boolean; status?: number }

const json = (s: z.ZodType) => z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
const jsonOut = (s: z.ZodType) => z.toJSONSchema(s, { io: "output", unrepresentable: "any" }) as Record<string, unknown>;
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", additionalProperties: false, properties, ...(required.length ? { required } : {}) });

const ROUTES: Route[] = [
  { m: "get", p: "/", tag: "Ops", sum: "API landing page: where the MCP endpoint is and how to get a test token", auth: "none" },
  { m: "get", p: "/health", tag: "Ops", sum: "Liveness probe", auth: "none" },
  { m: "get", p: "/ready", tag: "Ops", sum: "Readiness probe (database reachable and dataset seeded); 503 when unavailable", auth: "none" },
  { m: "get", p: "/openapi.json", tag: "Ops", sum: "This document", auth: "none" },
  { m: "post", p: "/api/eval/token", tag: "Evaluation", sum: "Create a fresh isolated evaluation user and return its MCP bearer token (required contract)", auth: "none", body: EvalTokenInput, ok: "`{ token }`" },
  { m: "post", p: "/mcp", tag: "MCP", sum: "MCP Streamable HTTP endpoint (JSON-RPC over POST, optional sessions for approval forms). Bearer token required. Tools: see /api/tools or tools/list", auth: "bearer", body: { type: "object", description: "JSON-RPC 2.0 request (initialize, tools/list, tools/call, ...)" } },
  { m: "get", p: "/.well-known/oauth-protected-resource", tag: "OAuth", sum: "Which authorization server protects /mcp (RFC 9728)", auth: "none" },
  { m: "get", p: "/.well-known/oauth-protected-resource/mcp", tag: "OAuth", sum: "Same, at the path-specific location", auth: "none" },
  { m: "get", p: "/.well-known/oauth-authorization-server", tag: "OAuth", sum: "Authorization server metadata (RFC 8414)", auth: "none" },
  { m: "post", p: "/oauth/register", tag: "OAuth", sum: "Dynamic client registration (public clients)", auth: "none", body: obj({ client_name: { type: "string" }, redirect_uris: { type: "array", items: { type: "string" } } }, ["redirect_uris"]), status: 201 },
  { m: "get", p: "/oauth/authorize", tag: "OAuth", sum: "Start authorization (code + PKCE S256): redirects to the consent page", auth: "none", status: 302 },
  { m: "post", p: "/oauth/token", tag: "OAuth", sum: "Exchange a code or refresh token (form encoded)", auth: "none", body: { type: "object" } },
  { m: "post", p: "/oauth/revoke", tag: "OAuth", sum: "Revoke a token (RFC 7009)", auth: "none", body: { type: "object" } },
  { m: "get", p: "/api/oauth/connections", tag: "OAuth", sum: "Apps connected to your account", auth: "session" },
  { m: "delete", p: "/api/oauth/connections/{id}", tag: "OAuth", sum: "Disconnect an app: its tokens stop working at once", auth: "session" },
  { m: "post", p: "/api/redteam", tag: "Security", sum: "Run the fixed attack list live against throwaway accounts", auth: "none", body: { type: "object" } },
  { m: "get", p: "/api/oauth/consent", tag: "OAuth", sum: "What the consent page shows (signed-in user)", auth: "session" },
  { m: "post", p: "/api/oauth/consent", tag: "OAuth", sum: "Allow or deny a connection (signed-in user; bearer tokens are refused)", auth: "session", body: obj({ request: { type: "string" }, approve: { type: "boolean" } }, ["request", "approve"]) },
  { m: "post", p: "/api/auth/signup", tag: "Auth", sum: "Create an account and start a session (sets httpOnly cookie)", auth: "none", body: SignupInput, status: 201 },
  { m: "post", p: "/api/auth/login", tag: "Auth", sum: "Log in (generic error for wrong email or password)", auth: "none", body: obj({ email: { type: "string", format: "email" }, password: { type: "string" } }, ["email", "password"]) },
  { m: "post", p: "/api/auth/logout", tag: "Auth", sum: "Destroy the session", auth: "session" },
  { m: "get", p: "/api/auth/me", tag: "Auth", sum: "Current user and profile (401 when logged out)", auth: "session" },
  { m: "get", p: "/api/auth/session", tag: "Auth", sum: "Session probe: always 200; user_id is null when logged out", auth: "none" },
  { m: "get", p: "/api/profile", tag: "Profile", sum: "Safety profile (diet, allergens, city, address, default budget)", auth: "session" },
  { m: "patch", p: "/api/profile", tag: "Profile", sum: "Update the safety profile", auth: "session", body: { type: "object" } },
  { m: "get", p: "/api/approvals", tag: "Orders", sum: "Orders a signed-in assistant is waiting for the person to approve (browser session only)", auth: "session" },
  { m: "post", p: "/api/approvals/{id}", tag: "Orders", sum: "Approve one such order; no bearer token can call this", auth: "session" },
  { m: "get", p: "/api/preferences", tag: "Profile", sum: "Taste preferences, including those inferred from real past orders (never safety constraints)", auth: "session" },
  { m: "patch", p: "/api/preferences", tag: "Profile", sum: "Edit taste preferences / turn inference off", auth: "session", body: PreferencePatch },
  { m: "delete", p: "/api/preferences", tag: "Profile", sum: "Reset taste preferences", auth: "session" },
  { m: "get", p: "/api/evals/latest", tag: "Evaluation", sum: "Latest stored evaluation artifact (404 when none)", auth: "none" },
  { m: "get", p: "/api/recommendations/now", tag: "Discovery", sum: "Time-of-day and weather-aware picks; only policy-eligible dishes are re-ranked", auth: "session" },
  { m: "get", p: "/api/catalog/restaurants", tag: "Discovery", sum: "Public restaurant list (descriptions are untrusted and flagged)", auth: "none" },
  { m: "get", p: "/api/tools", tag: "Tools", sum: "List the operations (same set as MCP, plus cart-edit helpers)", auth: "session" },
  { m: "post", p: "/api/tools/{name}", tag: "Tools", sum: "Execute an operation (see the per-tool paths below)", auth: "session", body: { type: "object" } },
  { m: "get", p: "/api/recommendations/meals", tag: "Discovery", sum: "Breakfast, lunch, snacks or dinner across restaurants (default: the current IST meal)", auth: "session" },
  { m: "post", p: "/api/groups", tag: "Groups", sum: "Create a group order (returns the invite token once)", auth: "session", body: obj({ restaurant_id: { type: "string", pattern: "^R\\d{3}$" } }, ["restaurant_id"]), status: 201 },
  { m: "post", p: "/api/groups/from-cart", tag: "Groups", sum: "Share your cart: copies it into a group and returns a 15-minute invite token", auth: "session", status: 201 },
  { m: "get", p: "/api/groups/active", tag: "Groups", sum: "Your shared cart that is still being filled, or null", auth: "session" },
  { m: "get", p: "/api/groups/{id}/stream", tag: "Groups", sum: "Live group board signal over SSE (members only)", auth: "session", sse: true },
  { m: "get", p: "/api/groups", tag: "Groups", sum: "Your groups", auth: "session" },
  { m: "get", p: "/api/groups/join/{token}", tag: "Groups", sum: "Preview a group before joining (reveals no host profile)", auth: "session" },
  { m: "post", p: "/api/groups/join/{token}", tag: "Groups", sum: "Join a group", auth: "session" },
  { m: "get", p: "/api/groups/{id}", tag: "Groups", sum: "Group board (members only; others get 404)", auth: "session" },
  { m: "get", p: "/api/groups/{id}/menu", tag: "Groups", sum: "The group's menu: your own blocks, and whether each dish is safe for every member", auth: "session" },
  { m: "put", p: "/api/groups/{id}/items", tag: "Groups", sum: "Set your quantity for a dish (must be safe for every member)", auth: "session", body: obj({ dish_id: { type: "string" }, quantity: { type: "integer", minimum: 0, maximum: 25 } }, ["dish_id", "quantity"]) },
  { m: "post", p: "/api/groups/{id}/lock", tag: "Groups", sum: "Host: pause ordering", auth: "session" },
  { m: "post", p: "/api/groups/{id}/unlock", tag: "Groups", sum: "Host: resume ordering", auth: "session" },
  { m: "post", p: "/api/groups/{id}/rotate-link", tag: "Groups", sum: "Host: invalidate the old invite and issue a new one", auth: "session" },
  { m: "post", p: "/api/groups/{id}/finalize", tag: "Groups", sum: "Host: copy the group into the host's cart (checkout still needs preview + confirmation)", auth: "session" },
  { m: "post", p: "/api/groups/{id}/cancel", tag: "Groups", sum: "Host: cancel the group", auth: "session" },
  { m: "post", p: "/api/groups/{id}/leave", tag: "Groups", sum: "Leave a group", auth: "session" },
  { m: "delete", p: "/api/groups/{id}/members/{uid}", tag: "Groups", sum: "Host: remove a member", auth: "session" },
  { m: "post", p: "/api/genie/chat", tag: "Genie", sum: "One chat turn. SSE includes preview and confirm_again. Send the displayed turn_id as review_turn_id when approving or declining.", auth: "session", body: obj({ conversation_id: { type: "string", maxLength: 60 }, message: { type: "string", maxLength: 1500 }, action: { enum: ["approve", "decline"] }, review_turn_id: { type: "string", maxLength: 60 } }), sse: true },
  { m: "get", p: "/api/genie/conversations/{id}", tag: "Genie", sum: "Text history of your own conversation", auth: "session" },
  { m: "get", p: "/api/orders/{id}/stream", tag: "Orders", sum: "Live order status over SSE (owner only; resumable with Last-Event-ID)", auth: "session", sse: true },
];

/** Normalises a Fastify path (`/a/:id`) to the OpenAPI form (`/a/{id}`). */
export const toOpenApiPath = (p: string) => p.replace(/:([A-Za-z_]+)/g, "{$1}");
/** Every documented method+path, used by the drift test. */
export const documentedRoutes = () => ROUTES.map((r) => `${r.m.toUpperCase()} ${r.p}`);

export function buildOpenApi(opts: { publicBaseUrl: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  const errResponses = (r: Route) => ({
    "400": { $ref: "#/components/responses/Error" },
    ...(r.auth !== "none" ? { "401": { $ref: "#/components/responses/Error" } } : {}),
    "404": { $ref: "#/components/responses/Error" }, "429": { $ref: "#/components/responses/Error" },
  });
  const security = (a: Auth) => (a === "none" ? [] : a === "bearer" ? [{ bearerAuth: [] }] : [{ sessionCookie: [] }, { bearerAuth: [] }]);
  for (const r of ROUTES) {
    const params = [...r.p.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const write = r.m !== "get";
    const csrf = r.auth === "session" && write ? [{ $ref: "#/components/parameters/Csrf" }] : [];
    const okStatus = String(r.status ?? 200);
    paths[r.p] ??= {};
    paths[r.p]![r.m] = {
      tags: [r.tag], summary: r.sum, operationId: `${r.m}_${r.p.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "")}`, security: security(r.auth),
      parameters: [...params, ...csrf],
      ...(r.body ? { requestBody: { required: true, content: { "application/json": { schema: r.body instanceof z.ZodType ? json(r.body) : r.body } } } } : {}),
      responses: { [okStatus]: r.sse ? { description: "Server-Sent Events stream", content: { "text/event-stream": { schema: { type: "string" } } } } : { description: r.ok ?? "Success", content: { "application/json": { schema: { type: "object" } } } }, ...errResponses(r) },
    };
  }
  // One typed path per operation, generated from the registry shared with MCP and Genie.
  for (const op of OPS) {
    paths[`/api/tools/${op.name}`] = {
      post: {
        tags: ["Tools"], summary: `${op.title} (${op.kind}${op.idempotent ? ", idempotent" : ""})`, description: op.description, operationId: `tool_${op.name}`,
        security: security("session"), parameters: [{ $ref: "#/components/parameters/Csrf" }],
        requestBody: { required: true, content: { "application/json": { schema: json(z.object(op.input)) } } },
        responses: { "200": { description: "Result", content: { "application/json": { schema: jsonOut(op.output) } } }, "400": { $ref: "#/components/responses/Error" }, "401": { $ref: "#/components/responses/Error" }, "404": { $ref: "#/components/responses/Error" } },
        "x-mcp-tool": op.name,
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Twiggy Genie API", version: "0.1.0",
      description: "Commerce API, MCP endpoint and Genie chat of Twiggy Genie. DEMO PLATFORM: delivery and payment are simulated. Every consequential operation is authenticated, validated and audited; user identity is derived only from the session cookie or bearer token, never from a request field. `place_order` requires a valid, unexpired confirmation id issued by `preview_order`; an external MCP client is responsible for obtaining genuine user consent before calling it.",
    },
    servers: [{ url: opts.publicBaseUrl }],
    tags: ["Ops", "Evaluation", "MCP", "OAuth", "Auth", "Profile", "Discovery", "Tools", "Groups", "Genie", "Orders"].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", description: "Token from POST /api/eval/token (evaluation users), or an OAuth access token (accepted by /mcp only). Used by MCP clients." },
        sessionCookie: { type: "apiKey", in: "cookie", name: "tg_session", description: "httpOnly session cookie set by signup/login. Writes also need the X-Twiggy-CSRF header and a matching Origin." },
      },
      parameters: { Csrf: { name: "X-Twiggy-CSRF", in: "header", required: true, schema: { type: "string", enum: ["1"] }, description: "Required on cookie-authenticated writes." } },
      schemas: {
        Error: obj({ error: obj({ code: { type: "string", enum: [...ERROR_CODES] }, message: { type: "string" }, details: { type: "object" }, correlation_id: { type: "string" } }, ["code", "message"]) }, ["error"]),
      },
      responses: { Error: { description: "Machine-readable error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
    },
  };
}
