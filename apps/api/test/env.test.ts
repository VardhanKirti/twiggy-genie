import { describe, expect, it } from "vitest";
import { parseValue } from "../src/env.js";
describe("parseValue", () => {
  it.each([
    ["", ""], ["# empty = local PGlite", ""], ["abc", "abc"], ["abc  # note", "abc"],
    ['"a b # c"', "a b # c"], ["postgres://u:p@h:5432/db?x=1#frag", "postgres://u:p@h:5432/db?x=1#frag"],
  ])("%j → %j", (raw, out) => expect(parseValue(raw)).toBe(out));
});
