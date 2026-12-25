import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createServer } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildApp } from "../src/http/app.js";
import { oauthClients } from "../src/db/schema.js";
import { findClient, redirectMatches, validRedirectUri } from "../src/services/oauth.js";
import { purgeExpiredVisitorData } from "../src/services/retention.js";
import { harness, type Harness } from "./helpers.js";

const WEB = "http://localhost:3000";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
let app: FastifyInstance; let base: string; let t: Harness; let cookie: string;

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });

beforeAll(async () => {
  t = await harness();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  app = await buildApp({ ctx: t.ctx, webOrigin: WEB, publicBaseUrl: base, production: false, logger: false, weather: { current: async () => null } });
  await app.listen({ port, host: "127.0.0.1" });
  const signup = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { email: "oauth@example.test", password: "password-123", name: "Asha", profile: { diet: "veg", allergens: ["peanut"], city: "Pune" } } });
  cookie = `tg_session=${signup.cookies.find((c) => c.name === "tg_session")!.value}`;
});
afterAll(async () => { await app.close(); });

const form = (url: string, body: Record<string, string>) =>
  fetch(`${base}${url}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const register = async (uris = [CALLBACK]) =>
  ((await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test assistant", redirect_uris: uris }) })).json()) as { client_id: string }).client_id;
const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
const authorize = (q: Record<string, string>) => fetch(`${base}/oauth/authorize?${new URLSearchParams(q)}`, { redirect: "manual" });
const consentHeaders = { "content-type": "application/json", "x-twiggy-csrf": "1", origin: WEB };
const decide = (request: string, approve: boolean, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: "/api/oauth/consent", headers: { ...consentHeaders, cookie, ...headers }, payload: { request, approve } });
const requestOf = (r: Response) => new URL(r.headers.get("location")!).searchParams.get("request")!;

async function newCode(clientId: string) {
  const p = pkce();
  const r = await authorize({ response_type: "code", client_id: clientId, redirect_uri: CALLBACK, code_challenge: p.challenge, code_challenge_method: "S256", state: "s1", resource: `${base}/mcp` });
  const back = new URL((await decide(requestOf(r), true)).json().redirect_to);
  return { code: back.searchParams.get("code")!, back, verifier: p.verifier };
}
const exchange = (clientId: string, code: string, verifier: string, over: Record<string, string> = {}) =>
  form("/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK, ...over });
const mcpStatus = async (token: string) => (await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status;

describe("official MCP SDK client, starting from only the /mcp URL", () => {
  it("discovers, registers, signs in and calls tools as that user", async () => {
    let client: any, tokens: any, verifier = "", authorizeUrl: URL | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl: "http://localhost:4567/callback",
      clientMetadata: { client_name: "SDK client", redirect_uris: ["http://localhost:4567/callback"], token_endpoint_auth_method: "none" },
      clientInformation: () => client, saveClientInformation: (c) => { client = c; },
      tokens: () => tokens, saveTokens: (v) => { tokens = v; },
      redirectToAuthorization: (u) => { authorizeUrl = u; },
      saveCodeVerifier: (v) => { verifier = v; }, codeVerifier: () => verifier,
    };
    expect(await auth(provider, { serverUrl: `${base}/mcp` })).toBe("REDIRECT");
    const toConsent = await fetch(authorizeUrl!, { redirect: "manual" });
    expect(toConsent.headers.get("location")).toContain(`${WEB}/oauth/consent?request=`);
    const info = await app.inject({ url: `/api/oauth/consent?request=${requestOf(toConsent)}`, headers: { cookie } });
    expect(info.json()).toMatchObject({ client_name: "SDK client", redirect_host: "localhost:4567", account: { email: "oauth@example.test" } });
    const code = new URL((await decide(requestOf(toConsent), true)).json().redirect_to).searchParams.get("code")!;
    expect(await auth(provider, { serverUrl: `${base}/mcp`, authorizationCode: code })).toBe("AUTHORIZED");

    const mcp = new Client({ name: "sdk", version: "1.0.0" });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider }));
    expect((await mcp.listTools()).tools.map((x) => x.name)).toContain("place_order");
    const profile = await mcp.callTool({ name: "get_profile", arguments: {} });
    expect(profile.structuredContent).toMatchObject({ diet: "veg", allergens: ["peanut"], city: "Pune" });
    await mcp.close();
  });
});

describe("what OAuth must refuse", () => {
  it("challenges an unauthenticated MCP call with the metadata address", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("never redirects to an unregistered callback, and requires PKCE S256 for this resource", async () => {
    const id = await register();
    const ok = { response_type: "code", client_id: id, redirect_uri: CALLBACK, code_challenge: pkce().challenge, code_challenge_method: "S256" };
    for (const bad of [{ ...ok, redirect_uri: "https://evil.example/cb" }, { ...ok, client_id: "cli_nope" }]) {
      const r = await authorize(bad);
      expect([r.status, r.headers.get("location")]).toEqual([400, null]);
    }
    const error = async (q: Record<string, string>) => new URL((await authorize(q)).headers.get("location")!).searchParams.get("error");
    expect(await error({ ...ok, code_challenge_method: "plain" })).toBe("invalid_request");
    expect(await error({ ...ok, resource: "https://other.example/mcp" })).toBe("invalid_target");
    expect(await error({ ...ok, response_type: "token" })).toBe("unsupported_response_type");
  });

  it("only a signed-in browser with the CSRF header can approve, and only once", async () => {
    const id = await register();
    const request = requestOf(await authorize({ response_type: "code", client_id: id, redirect_uri: CALLBACK, code_challenge: pkce().challenge, code_challenge_method: "S256" }));
    const bearer = (await app.inject({ method: "POST", url: "/api/eval/token", payload: { diet: "veg", city: "Pune" } })).json().token;
    expect((await app.inject({ method: "POST", url: "/api/oauth/consent", headers: { ...consentHeaders, authorization: `Bearer ${bearer}` }, payload: { request, approve: true } })).statusCode).toBe(401);
    expect((await decide(request, true, { "x-twiggy-csrf": "0" })).statusCode).toBe(403);
    expect((await decide(request, true, { origin: "https://evil.example" })).statusCode).toBe(403);
    const denied = new URL((await decide(request, false)).json().redirect_to);
    expect([denied.searchParams.get("error"), denied.searchParams.get("code"), denied.searchParams.get("iss")]).toEqual(["access_denied", null, base]);
    expect((await decide(request, true)).statusCode).toBe(404);
  });

  it("binds the code to its verifier, client and callback, and ends the grant on replay", async () => {
    const id = await register(), other = await register();
    const { code, verifier, back } = await newCode(id);
    expect([back.searchParams.get("state"), back.searchParams.get("iss")]).toEqual(["s1", base]);
    for (const bad of [await exchange(id, code, pkce().verifier), await exchange(other, code, verifier), await exchange(id, code, verifier, { redirect_uri: "https://claude.ai/other" })]) {
      expect(bad.status).toBe(400); expect((await bad.json() as { error: string }).error).toBe("invalid_grant");
    }
    const ok = await exchange(id, code, verifier);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const tokens = await ok.json() as { access_token: string };
    expect(await mcpStatus(tokens.access_token)).toBe(200);
    expect((await exchange(id, code, verifier)).status).toBe(400); // replay
    expect(await mcpStatus(tokens.access_token)).toBe(401);
  });

  it("an OAuth token works on /mcp only", async () => {
    const id = await register(); const { code, verifier } = await newCode(id);
    const { access_token } = await (await exchange(id, code, verifier)).json() as { access_token: string };
    const rest = await app.inject({ url: "/api/profile", headers: { authorization: `Bearer ${access_token}` } });
    expect(rest.statusCode).toBe(401);
  });

  it("rotates refresh tokens, revokes on reuse, and expires access tokens", async () => {
    const id = await register(); const { code, verifier } = await newCode(id);
    type T = { access_token: string; refresh_token: string };
    const first = await (await exchange(id, code, verifier)).json() as T;
    const refresh = (token: string) => form("/oauth/token", { grant_type: "refresh_token", client_id: id, refresh_token: token });
    t.advance(3601);
    expect(await mcpStatus(first.access_token)).toBe(401);
    const second = await (await refresh(first.refresh_token)).json() as T;
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await mcpStatus(second.access_token)).toBe(200);
    expect((await refresh(first.refresh_token)).status).toBe(400); // reuse of a rotated token
    expect((await refresh(second.refresh_token)).status).toBe(400);
    expect(await mcpStatus(second.access_token)).toBe(401);
  });

  it("lets a client disconnect", async () => {
    const id = await register(); const { code, verifier } = await newCode(id);
    const k = await (await exchange(id, code, verifier)).json() as { access_token: string; refresh_token: string };
    expect((await form("/oauth/revoke", { client_id: id, token: k.refresh_token })).status).toBe(200);
    expect(await mcpStatus(k.access_token)).toBe(401);
  });

  it("tells a client with an unknown id to register again", async () => {
    const r = await form("/oauth/token", { grant_type: "refresh_token", client_id: "cli_gone", refresh_token: "x" });
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([401, "invalid_client"]);
  });

  it("cleanup never disconnects an app someone is signed in through", async () => {
    const used = await register(), idle = await register();
    const { code, verifier } = await newCode(used);
    const k = await (await exchange(used, code, verifier)).json() as { refresh_token: string };
    await t.ctx.db.update(oauthClients).set({ createdAt: new Date("2020-01-01") }); // every app is now old
    await purgeExpiredVisitorData({ ...t.ctx, now: () => new Date() }, 1000); // 1000 days: the accounts here are kept
    expect(await findClient(t.ctx, used)).not.toBeNull();
    expect(await findClient(t.ctx, idle)).toBeNull();
    expect((await form("/oauth/token", { grant_type: "refresh_token", client_id: used, refresh_token: k.refresh_token })).status).toBe(200);
  });

  it("accepts only https or loopback callbacks", () => {
    for (const bad of ["http://evil.example/cb", "javascript:alert(1)", "https://a.example/cb#x", "https://u:p@a.example/cb", "cursor://x"]) expect(validRedirectUri(bad), bad).toBe(false);
    expect(redirectMatches("http://localhost:1/callback", "http://localhost:3118/callback")).toBe(true);
    expect(redirectMatches("http://localhost:1/callback", "http://localhost:3118/other")).toBe(false);
    expect(redirectMatches("https://a.example/cb", "https://a.example:444/cb")).toBe(false);
  });
});

describe("connected apps", () => {
  it("lists what the user approved, lets only them disconnect it, and stops its token", async () => {
    const id = await register(); const { code, verifier } = await newCode(id);
    const k = await (await exchange(id, code, verifier)).json() as { access_token: string };
    const mine = async () => (await app.inject({ url: "/api/oauth/connections", headers: { cookie } })).json().connections as { id: string; app: string; returns_to: string }[];
    const before = await mine();
    expect(before[0]).toMatchObject({ app: "Test assistant", returns_to: "claude.ai" });
    const other = await app.inject({ method: "POST", url: "/api/auth/signup", payload: { email: "other@example.test", password: "password-123", name: "B", profile: { diet: "veg", city: "Pune" } } });
    const otherCookie = `tg_session=${other.cookies.find((c) => c.name === "tg_session")!.value}`;
    const drop = (c: string) => app.inject({ method: "DELETE", url: `/api/oauth/connections/${before[0]!.id}`, headers: { cookie: c, "x-twiggy-csrf": "1", origin: WEB } });
    expect((await drop(otherCookie)).statusCode).toBe(404);
    expect(await mcpStatus(k.access_token)).toBe(200);
    expect((await drop(cookie)).statusCode).toBe(200);
    expect(await mcpStatus(k.access_token)).toBe(401);
    expect((await mine()).map((c) => c.id)).not.toContain(before[0]!.id);
  });
});
