/**
 * OAuth 2.1 authorization server for the MCP endpoint, so an assistant (Claude, ChatGPT) can be connected with just the
 * /mcp URL. Public clients only: dynamic registration (RFC 7591), authorization code with PKCE S256, rotating refresh tokens.
 * Only hashes of codes and tokens are stored. An OAuth access token is accepted by /mcp and nowhere else.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { apiTokens, oauthClients, oauthGrants, oauthRefreshTokens, users } from "../db/schema.js";
import type { Ctx } from "../lib/ctx.js";
import { AppError } from "../lib/errors.js";
import { newId, randomToken, sha256 } from "../lib/ids.js";

export const OAUTH_SCOPE = "orders";
const REQUEST_TTL_MS = 10 * 60_000; // time to log in and decide
const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_SECONDS = 3600;
const REFRESH_TTL_MS = 30 * 86_400_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An error in the OAuth wire format ({error, error_description}). */
export class OAuthError extends Error {
  constructor(readonly error: string, description: string, readonly status = 400) { super(description); }
}

export function validRedirectUri(v: string): boolean {
  if (v.length > 2000) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
}

/** Exact match. The one exception (RFC 8252): a loopback callback may use any port. */
export function redirectMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  if (!validRedirectUri(given)) return false;
  const a = new URL(registered), b = new URL(given);
  if (a.protocol !== "http:" || !LOOPBACK.has(a.hostname)) return false;
  a.port = ""; b.port = "";
  return a.href === b.href;
}

export async function registerClient(ctx: Ctx, input: { client_name?: string | undefined; redirect_uris: string[] }) {
  if (!input.redirect_uris.every(validRedirectUri))
    throw new OAuthError("invalid_redirect_uri", "Redirect URIs must be https, or http on localhost, without a fragment or credentials.");
  // The name is chosen by the client and shown to the user, so it is untrusted: no control or direction-override characters.
  const name = (input.client_name ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 60) || "An unnamed app";
  const id = newId("cli");
  await ctx.db.insert(oauthClients).values({ id, name, redirectUris: input.redirect_uris });
  return {
    client_id: id, client_name: name, redirect_uris: input.redirect_uris, token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: OAUTH_SCOPE,
    client_id_issued_at: Math.floor(ctx.now().getTime() / 1000),
  };
}

export async function findClient(ctx: Ctx, id: string) {
  const [c] = await ctx.db.select().from(oauthClients).where(eq(oauthClients.id, id)).limit(1);
  return c ?? null;
}

/** Store a validated authorization request until the signed-in user decides. Returns the handle for the consent page. */
export async function createRequest(ctx: Ctx, r: { clientId: string; redirectUri: string; codeChallenge: string; state: string | null }): Promise<string> {
  const handle = randomToken(32);
  await ctx.db.insert(oauthGrants).values({
    id: newId("gnt"), clientId: r.clientId, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, state: r.state,
    requestHash: sha256(handle), expiresAt: new Date(ctx.now().getTime() + REQUEST_TTL_MS),
  });
  return handle;
}

const gone = () => new AppError("NOT_FOUND", "This sign-in request has expired. Start again from your assistant.", {}, 404);
const openRequest = (ctx: Ctx, handle: string) =>
  and(eq(oauthGrants.requestHash, sha256(handle)), isNull(oauthGrants.userId), gt(oauthGrants.expiresAt, ctx.now()));

export async function describeRequest(ctx: Ctx, userId: string, handle: string) {
  const [g] = await ctx.db.select().from(oauthGrants).where(openRequest(ctx, handle)).limit(1);
  if (!g) throw gone();
  const client = await findClient(ctx, g.clientId);
  const [u] = await ctx.db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return { client_name: client!.name, redirect_host: new URL(g.redirectUri).host, account: { name: u!.name, email: u!.email } };
}

/** The user's decision. The request is consumed atomically either way, so it can be answered only once. */
export async function decideRequest(ctx: Ctx, userId: string, handle: string, approve: boolean, issuer: string): Promise<{ redirect_to: string }> {
  const code = randomToken(32);
  const [g] = await ctx.db.update(oauthGrants).set({
    userId, requestHash: null, codeHash: approve ? sha256(code) : null, revokedAt: approve ? null : ctx.now(),
    expiresAt: new Date(ctx.now().getTime() + CODE_TTL_MS),
  }).where(openRequest(ctx, handle)).returning();
  if (!g) throw gone();
  const to = new URL(g.redirectUri);
  if (approve) to.searchParams.set("code", code);
  else to.searchParams.set("error", "access_denied");
  if (g.state !== null) to.searchParams.set("state", g.state);
  to.searchParams.set("iss", issuer);
  return { redirect_to: to.href };
}

const badGrant = () => new OAuthError("invalid_grant", "The grant is invalid, expired or already used.");

async function lockGrant(ctx: Ctx, grantId: string) {
  const [g] = await ctx.db.select().from(oauthGrants).where(eq(oauthGrants.id, grantId)).for("update");
  return g!;
}

/** Runs `claim` with the database bound to a transaction. "replayed" is returned, not thrown, so the revocation commits. */
async function claimAndIssue<T>(ctx: Ctx, claim: (tx: Ctx) => Promise<T | "replayed">): Promise<T> {
  const out = await ctx.db.transaction((tx) => claim({ ...ctx, db: tx }));
  if (out === "replayed") throw badGrant();
  return out;
}

async function requireClient(ctx: Ctx, id: string): Promise<void> {
  // Distinct from invalid_grant: it tells the client to register again instead of retrying a dead id.
  if (!(await findClient(ctx, id))) throw new OAuthError("invalid_client", "Unknown client. Register again.", 401);
}

/** A replayed code or refresh token means a copy exists somewhere: end the whole grant. */
async function revokeGrant(ctx: Ctx, grantId: string): Promise<void> {
  await ctx.db.update(oauthGrants).set({ revokedAt: ctx.now() }).where(eq(oauthGrants.id, grantId));
  await ctx.db.update(apiTokens).set({ revokedAt: ctx.now() }).where(eq(apiTokens.grantId, grantId));
}

async function issueTokens(ctx: Ctx, grantId: string, userId: string) {
  const access = `tg_${randomToken(32)}`, refresh = `tgr_${randomToken(32)}`;
  await ctx.db.insert(apiTokens).values({
    tokenHash: sha256(access), userId, kind: "oauth", grantId, expiresAt: new Date(ctx.now().getTime() + ACCESS_TTL_SECONDS * 1000),
  });
  await ctx.db.insert(oauthRefreshTokens).values({ tokenHash: sha256(refresh), grantId, expiresAt: new Date(ctx.now().getTime() + REFRESH_TTL_MS) });
  return { access_token: access, token_type: "Bearer" as const, expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: OAUTH_SCOPE };
}

function pkceMatches(challenge: string, verifier: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const a = Buffer.from(createHash("sha256").update(verifier).digest("base64url")), b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function exchangeCode(ctx: Ctx, p: { code: string; clientId: string; redirectUri: string; codeVerifier: string }) {
  await requireClient(ctx, p.clientId);
  return claimAndIssue(ctx, async (tx) => {
    const [found] = await tx.db.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.codeHash, sha256(p.code))).limit(1);
    if (!found) throw badGrant();
    const g = await lockGrant(tx, found.id);
    if (g.clientId !== p.clientId) throw badGrant();
    if (g.codeUsedAt) { await revokeGrant(tx, g.id); return "replayed"; }
    if (g.revokedAt || g.expiresAt.getTime() <= ctx.now().getTime() || g.redirectUri !== p.redirectUri || !pkceMatches(g.codeChallenge, p.codeVerifier)) throw badGrant();
    await tx.db.update(oauthGrants).set({ codeUsedAt: ctx.now() }).where(eq(oauthGrants.id, g.id));
    return issueTokens(tx, g.id, g.userId!);
  });
}

async function findRefresh(ctx: Ctx, token: string) {
  const [r] = await ctx.db.select({ t: oauthRefreshTokens, g: oauthGrants }).from(oauthRefreshTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthRefreshTokens.grantId)).where(eq(oauthRefreshTokens.tokenHash, sha256(token))).limit(1);
  return r ?? null;
}

export async function refreshTokens(ctx: Ctx, p: { refreshToken: string; clientId: string }) {
  await requireClient(ctx, p.clientId);
  return claimAndIssue(ctx, async (tx) => {
    const found = await findRefresh(tx, p.refreshToken);
    if (!found || found.g.clientId !== p.clientId) throw badGrant();
    const g = await lockGrant(tx, found.g.id);
    const { t } = (await findRefresh(tx, p.refreshToken))!; // re-read under the lock
    if (t.usedAt) { await revokeGrant(tx, g.id); return "replayed"; }
    if (g.revokedAt || t.expiresAt.getTime() <= ctx.now().getTime()) throw badGrant();
    await tx.db.update(oauthRefreshTokens).set({ usedAt: ctx.now() }).where(eq(oauthRefreshTokens.tokenHash, t.tokenHash));
    return issueTokens(tx, g.id, g.userId!);
  });
}

/** RFC 7009. Unknown tokens are not an error. A client can only revoke what was issued to it. */
export async function revokeOAuthToken(ctx: Ctx, p: { token: string; clientId: string }): Promise<void> {
  await requireClient(ctx, p.clientId);
  const r = await findRefresh(ctx, p.token);
  if (r) { if (r.g.clientId === p.clientId) await revokeGrant(ctx, r.g.id); return; }
  const [a] = await ctx.db.select({ g: oauthGrants }).from(apiTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, apiTokens.grantId)).where(eq(apiTokens.tokenHash, sha256(p.token))).limit(1);
  if (a && a.g.clientId === p.clientId) await ctx.db.update(apiTokens).set({ revokedAt: ctx.now() }).where(eq(apiTokens.tokenHash, sha256(p.token)));
}

/** The apps this user is signed in through right now: an approved grant with a refresh token still usable. */
export async function listConnections(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select({ g: oauthGrants, name: oauthClients.name, t: oauthRefreshTokens }).from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .innerJoin(oauthRefreshTokens, eq(oauthRefreshTokens.grantId, oauthGrants.id))
    .where(eq(oauthGrants.userId, userId));
  const live = rows.filter((r) => !r.g.revokedAt && !r.t.usedAt && r.t.expiresAt.getTime() > ctx.now().getTime());
  return {
    connections: live.sort((a, b) => b.g.createdAt.getTime() - a.g.createdAt.getTime())
      .map((r) => ({ id: r.g.id, app: r.name, returns_to: new URL(r.g.redirectUri).host, connected_at: r.g.createdAt.toISOString() })),
  };
}

/** Disconnect one app. Scoped to the owner, so another person's id does nothing but 404. */
export async function disconnect(ctx: Ctx, userId: string, grantId: string): Promise<void> {
  const [g] = await ctx.db.select({ id: oauthGrants.id }).from(oauthGrants).where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId))).limit(1);
  if (!g) throw new AppError("NOT_FOUND", "No such connection.", {}, 404);
  await revokeGrant(ctx, g.id);
}
