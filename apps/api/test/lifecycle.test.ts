import { describe, expect, it } from "vitest";
import { CANCELLABLE, canTransition, isTerminal } from "../src/lib/lifecycle.js";
import { newId, safeEqual } from "../src/lib/ids.js";

const ALL = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
const LEGAL = new Set(["PLACED>ACCEPTED", "ACCEPTED>PREPARING", "PREPARING>OUT_FOR_DELIVERY", "OUT_FOR_DELIVERY>DELIVERED", "PLACED>CANCELLED", "ACCEPTED>CANCELLED"]);

describe("order lifecycle: the full transition matrix", () => {
  it("exactly the six documented transitions are legal; every other pair of states is refused", () => {
    for (const from of ALL) for (const to of ALL)
      expect(canTransition(from, to), `${from} -> ${to}`).toBe(LEGAL.has(`${from}>${to}`));
  });
  it("terminal states are DELIVERED and CANCELLED only, and nothing leaves them", () => {
    expect(ALL.filter(isTerminal)).toEqual(["DELIVERED", "CANCELLED"]);
    for (const t of ["DELIVERED", "CANCELLED"] as const) for (const to of ALL) expect(canTransition(t, to)).toBe(false);
    expect(isTerminal("NOT_A_STATUS")).toBe(false);
  });
  it("cancellation is allowed only before the kitchen starts cooking", () => {
    expect([...CANCELLABLE]).toEqual(["PLACED", "ACCEPTED"]);
  });
});

describe("ids", () => {
  it("safeEqual compares by value and is false for different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
  it("newId is prefixed, url-safe and unique", () => {
    const ids = new Set(Array.from({ length: 500 }, () => newId("ord")));
    expect(ids.size).toBe(500);
    for (const i of ids) expect(i).toMatch(/^ord_[A-Za-z0-9_-]{12}$/);
  });
});
