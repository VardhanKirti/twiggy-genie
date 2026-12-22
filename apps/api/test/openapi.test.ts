import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import SwaggerParser from "@apidevtools/swagger-parser";
import { buildApp } from "../src/http/app.js";
import { documentedRoutes } from "../src/http/openapi.js";
import { ERROR_CODES } from "../src/lib/errors.js";
import { MANDATORY_TOOLS, OPS } from "../src/ops.js";
import { harness } from "./helpers.js";

let app: FastifyInstance; let doc: Record<string, any>;
beforeAll(async () => {
  const { ctx } = await harness();
  app = await buildApp({ ctx, webOrigin: "http://localhost:3000", publicBaseUrl: "http://localhost:3001", production: false, logger: false, weather: { current: async () => null } });
  const r = await app.inject({ method: "GET", url: "/openapi.json" });
  expect(r.statusCode).toBe(200);
  doc = r.json();
});
afterAll(async () => { await app.close(); });

describe("OpenAPI document", () => {
  it("is a valid OpenAPI 3.1 document according to an independent validator", async () => {
    expect(doc.openapi).toBe("3.1.0");
    await SwaggerParser.validate(structuredClone(doc) as never); // throws on any structural/$ref error
  });

  it("documents exactly the routes that are registered (no drift in either direction)", () => {
    // GET/DELETE /mcp only answer 405 (stateless transport); they are described on POST /mcp.
    const registered = new Set(app.routeTable.filter((r) => !["GET /mcp", "DELETE /mcp"].includes(r)));
    expect(registered.size, "route table must not be empty").toBeGreaterThan(30);
    const documented = new Set(documentedRoutes());
    expect([...registered].filter((r) => !documented.has(r)).sort(), "registered but undocumented").toEqual([]);
    expect([...documented].filter((r) => !registered.has(r)).sort(), "documented but not registered").toEqual([]);
  });

  it("has a typed path for every operation, generated from the registry shared with MCP", () => {
    for (const op of OPS) {
      const p = doc.paths[`/api/tools/${op.name}`]?.post;
      expect(p, op.name).toBeTruthy();
      expect(p["x-mcp-tool"]).toBe(op.name);
      expect(p.requestBody.content["application/json"].schema.type).toBe("object");
      expect(p.responses["200"].content["application/json"].schema).toBeTruthy();
    }
    for (const t of MANDATORY_TOOLS) expect(doc.paths[`/api/tools/${t}`], `mandatory tool ${t}`).toBeTruthy();
    const add = doc.paths["/api/tools/add_to_cart"].post.requestBody.content["application/json"].schema;
    expect(add.required).toContain("dish_id");
    expect(Object.keys(add.properties)).not.toContain("user_id"); // identity is never an argument
  });

  it("describes the required evaluation contract and the machine-readable error codes", () => {
    const token = doc.paths["/api/eval/token"].post;
    expect(token.security).toEqual([]);
    const body = token.requestBody.content["application/json"].schema;
    expect(Object.keys(body.properties).sort()).toEqual(["allergens", "budget", "city", "diet"]);
    expect(doc.components.schemas.Error.properties.error.properties.code.enum).toEqual([...ERROR_CODES]);
    expect(ERROR_CODES).toContain("CONFIRMATION_EXPIRED");
  });

  it("marks authentication correctly: MCP is bearer-only, user data needs a session or bearer, writes need CSRF", () => {
    expect(doc.paths["/mcp"].post.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.paths["/api/groups"].post.security).toEqual([{ sessionCookie: [] }, { bearerAuth: [] }]);
    expect(doc.paths["/api/groups"].post.parameters.some((p: any) => p.$ref?.endsWith("/Csrf"))).toBe(true);
    expect(doc.paths["/api/groups"].get.parameters.some((p: any) => p.$ref?.endsWith("/Csrf"))).toBe(false);
    expect(doc.paths["/health"].get.security).toEqual([]);
  });

  it("never contains credentials or internal paths", () => {
    const text = JSON.stringify(doc);
    expect(text).not.toMatch(/sk-[A-Za-z0-9]{10,}|AIza|gsk_|cnf_[A-Za-z0-9_-]{10,}|E:\\\\|\/Users\//);
  });
});
