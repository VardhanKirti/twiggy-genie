import { describe, expect, it, vi } from "vitest";
import { firstConnection } from "../src/db/client.js";
import { parseValue } from "../src/env.js";
describe("parseValue", () => {
  it.each([
    ["", ""], ["# empty = local PGlite", ""], ["abc", "abc"], ["abc  # note", "abc"],
    ['"a b # c"', "a b # c"], ["postgres://u:p@h:5432/db?x=1#frag", "postgres://u:p@h:5432/db?x=1#frag"],
  ])("%j → %j", (raw, out) => expect(parseValue(raw)).toBe(out));
});

describe("first database connection", () => {
  it("retries, names only the server, and gives up after the last attempt", async () => {
    const url = "postgresql://someone:s3cret-value@db.example.test/app";
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((l) => { lines.push(String(l)); });
    const err = vi.spyOn(console, "error").mockImplementation((l) => { lines.push(String(l)); });
    let tries = 0;
    await firstConnection(url, async () => { if (++tries < 2) throw new Error("timeout"); }, 3, 1);
    expect(tries).toBe(2);
    await expect(firstConnection(url, async () => { throw new Error("down"); }, 2, 1)).rejects.toThrow("down");
    expect(lines.join("\n")).toContain("db.example.test:5432");
    expect(lines.join("\n")).not.toContain("s3cret");
    log.mockRestore(); err.mockRestore();
  });
});
