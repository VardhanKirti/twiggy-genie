import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../lib/ctx.js";
import {
  OAUTH_SCOPE, OAuthError, createRequest, decideRequest, disconnect, listConnections, describeRequest, exchangeCode, findClient, redirectMatches,
  refreshTokens, registerClient, revokeOAuthToken,
} from "../services/oauth.js";

export interface OAuthRouteOptions {
  ctx: Ctx;
  issuer: string; // this API's public URL, without a trailing slash
  webOrigin: string; // where the consent page lives
  /** Signed-in browser session only (with CSRF protection on writes). A bearer token must never approve a connection. */
  sessionUser: (req: FastifyRequest) => Promise<string>;
}

export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";
const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

const Register = z.object({ client_name: z.string().max(200).optional(), redirect_uris: z.array(z.string()).min(1).max(5) });
const Handle = z.string().regex(/^[\w-]{20,100}$/);

export async function registerOAuthRoutes(app: FastifyInstance, o: OAuthRouteOptions) {
  const { ctx, issuer } = o;
  const resource = `${issuer}/mcp`;
  const sameResource = (v: string) => v.replace(/\/+$/, "") === resource;

  const protectedResource = async () => ({ resource, authorization_servers: [issuer], scopes_supported: [OAUTH_SCOPE], bearer_methods_supported: ["header"] });
  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get(RESOURCE_METADATA_PATH, protectedResource);
  app.get("/.well-known/oauth-authorization-server", async () => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    scopes_supported: [OAUTH_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  }));

  // Its own scope: form bodies are accepted by these OAuth endpoints and nowhere else in the app.
  await app.register(async (s) => {
    s.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

    const fail = (reply: FastifyReply, e: unknown) => {
      if (e instanceof OAuthError) return reply.status(e.status).send({ error: e.error, error_description: e.message });
      if (e instanceof z.ZodError) return reply.status(400).send({ error: "invalid_request", error_description: "Missing or invalid parameters." });
      throw e;
    };
    const noStore = (reply: FastifyReply) => reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");

    s.post("/oauth/register", perMinute(30), async (req, reply) => {
      try { return await noStore(reply).status(201).send(await registerClient(ctx, Register.parse(req.body))); }
      catch (e) { return fail(reply, e); }
    });

    s.get("/oauth/authorize", perMinute(60), async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const str = (k: string) => (typeof q[k] === "string" ? (q[k] as string) : undefined);
      // Until the client and its callback are verified, errors are shown here and NEVER redirected.
      const client = await findClient(ctx, str("client_id") ?? "");
      const redirectUri = str("redirect_uri") ?? "";
      if (!client || !client.redirectUris.some((r) => redirectMatches(r, redirectUri)))
        return reply.status(400).type("text/plain").send("This sign-in link is not valid: unknown app or callback address.");
      const state = str("state") ?? null;
      const back = (error: string, description: string) => {
        const to = new URL(redirectUri);
        to.searchParams.set("error", error); to.searchParams.set("error_description", description);
        if (state !== null) to.searchParams.set("state", state);
        to.searchParams.set("iss", issuer);
        return reply.redirect(to.href);
      };
      if (str("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
      const challenge = str("code_challenge") ?? "";
      if (str("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back("invalid_request", "PKCE with S256 is required.");
      const res = str("resource");
      if (res !== undefined && !sameResource(res)) return back("invalid_target", `The only resource is ${resource}.`);
      if ((state?.length ?? 0) > 1000) return back("invalid_request", "state is too long.");
      const handle = await createRequest(ctx, { clientId: client.id, redirectUri, codeChallenge: challenge, state });
      return reply.header("Cache-Control", "no-store").redirect(`${o.webOrigin.replace(/\/+$/, "")}/oauth/consent?request=${handle}`);
    });

    s.post("/oauth/token", perMinute(60), async (req, reply) => {
      try {
        const b = (req.body ?? {}) as Record<string, unknown>;
        if (typeof b.resource === "string" && !sameResource(b.resource)) throw new OAuthError("invalid_target", `The only resource is ${resource}.`);
        noStore(reply);
        if (b.grant_type === "authorization_code") {
          const p = z.object({ code: z.string(), client_id: z.string(), redirect_uri: z.string(), code_verifier: z.string() }).parse(b);
          return await reply.send(await exchangeCode(ctx, { code: p.code, clientId: p.client_id, redirectUri: p.redirect_uri, codeVerifier: p.code_verifier }));
        }
        if (b.grant_type === "refresh_token") {
          const p = z.object({ refresh_token: z.string(), client_id: z.string() }).parse(b);
          return await reply.send(await refreshTokens(ctx, { refreshToken: p.refresh_token, clientId: p.client_id }));
        }
        throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
      } catch (e) { return fail(reply, e); }
    });

    s.post("/oauth/revoke", perMinute(60), async (req, reply) => {
      try {
        const p = z.object({ token: z.string(), client_id: z.string() }).parse(req.body);
        await revokeOAuthToken(ctx, { token: p.token, clientId: p.client_id });
        return await noStore(reply).send({});
      } catch (e) { return fail(reply, e); }
    });
  });

  // Consent, called by the web page through the /api proxy with the user's session cookie.
  app.get("/api/oauth/consent", async (req) => {
    const uid = await o.sessionUser(req);
    return describeRequest(ctx, uid, z.object({ request: Handle }).parse(req.query).request);
  });
  app.post("/api/oauth/consent", perMinute(30), async (req) => {
    const uid = await o.sessionUser(req);
    const b = z.object({ request: Handle, approve: z.boolean() }).strict().parse(req.body);
    return decideRequest(ctx, uid, b.request, b.approve, issuer);
  });
  app.get("/api/oauth/connections", async (req) => listConnections(ctx, await o.sessionUser(req)));
  app.delete("/api/oauth/connections/:id", async (req) => {
    const uid = await o.sessionUser(req);
    await disconnect(ctx, uid, z.object({ id: z.string().max(80) }).parse(req.params).id);
    return { ok: true };
  });
}
