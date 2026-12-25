import { describe, expect, it } from "vitest";
import { asksToAdd, asksToCancel, asksWhereOrderIs, cancelsTheOrder, goAheadWithoutSaying, onlyBrowsing, parseEdit, parseSwap, pickSwap, wantsCheapest } from "../src/agent/edits.js";
import { replyHint } from "../src/agent/language.js";

describe("one-meaning follow-ups", () => {
  it.each([
    ["make it two", "set", 2], ["actually make that three", "set", 3], ["isko do kar do", "set", 2], ["do plate kar do", "set", 2],
    ["इसे दो कर दो", "set", 2], ["इसे एक कर दो", "set", 1], ["haan lekin do kar do", undefined, undefined],
    ["add five more of it", "add", 5], ["one more", "add", 1], ["ek aur kar do", "add", 1],
  ])("%s", (said, kind, n) => {
    const got = parseEdit(said);
    if (kind) expect(got).toEqual({ kind, n }); else expect(got?.kind ?? "set").toBe("set");
  });
  it.each(["remove it", "remove it please", "rehne do, cart se hata do", "इसे हटा दो", "isko hata do"])("removes: %s", (said) => expect(parseEdit(said)).toEqual({ kind: "remove" }));
  it.each(["2", "the second one", "order two dosas", "add a paneer dish", "remove the paneer and add rice", "make it spicy", "kar do", "हाँ", "do not remove it", "doosra wala add karo"])("leaves alone: %s", (said) => expect(parseEdit(said)).toBeNull());
  it("knows the cheapest one, browsing and cancelling in three languages", () => {
    for (const s of ["add the cheapest one", "sabse sasta wala add karo", "सबसे सस्ता वाला ऐड कर दो"]) expect(wantsCheapest(s)).toBe(true);
    expect(wantsCheapest("order the cheapest veg dish")).toBe(false);
    for (const s of ["show me chicken dishes", "kuch chicken wali dishes dikhao", "कुछ खाना दिखाओ"]) expect(onlyBrowsing(s)).toBe(true);
    expect(onlyBrowsing("show me a dosa and order it")).toBe(false);
    for (const s of ["cancel my order", "yes, cancel it", "cancel kar do", "हाँ, कैंसिल कर दो", "ऑर्डर रद्द करो"]) expect(asksToCancel(s)).toBe(true);
    for (const s of ["don't cancel", "cancel mat karo", "कैंसिल मत करो", "can i cancel?", "where is my order"]) expect(asksToCancel(s)).toBe(false);
  });
  it("knows what is about the order, and what only says go ahead", () => {
    for (const s of ["cancel it", "yes, cancel it", "cancel my order", "इसे कैंसिल कर दो", "हाँ, कैंसिल कर दो", "order cancel kar do"]) expect(cancelsTheOrder(s)).toBe(true);
    for (const s of ["cancel the paneer", "don't cancel it", "where is it?"]) expect(cancelsTheOrder(s)).toBe(false);
    for (const s of ["where is it?", "where is my order?", "mera order kahan tak pahuncha?", "मेरा ऑर्डर कहाँ है?", "track my order"]) expect(asksWhereOrderIs(s)).toBe(true);
    expect(asksWhereOrderIs("where can I get dosa")).toBe(false);
    for (const s of ["order kar do", "add it", "order it"]) expect(goAheadWithoutSaying(s)).toBe(true);
    expect(goAheadWithoutSaying("order two dosas")).toBe(false);
    for (const s of ["add a chicken biryani", "ek masala dosa mangao", "order a dosa"]) expect(asksToAdd(s)).toBe(true);
    expect(asksToAdd("show me what I can add")).toBe(false);
  });
  it("reads a swap and picks the same dish in a milder or cheaper variant", () => {
    for (const s of ["actually swap it for something less spicy", "something less spicy instead", "isse kam teekha wala kar do"]) expect(parseSwap(s)).toBe("milder");
    for (const s of ["swap it for a cheaper one", "isse sasta wala kar do", "इससे सस्ता वाला कर दो"]) expect(parseSwap(s)).toBe("cheaper");
    expect(parseSwap("show me something less spicy than butter chicken")).toBeNull();
    const d = (dish_id: string, name: string, price_inr: number, spice_level: number, veg_type = "nonveg", orderable = true) => ({ dish_id, name, price_inr, spice_level, veg_type, rating: 4, orderable });
    const menu = [d("1", "Butter Chicken (Regular)", 272, 2), d("2", "Butter Chicken (Special)", 409, 1), d("3", "Jeera Rice", 200, 0, "veg"), d("4", "Rogan Josh", 250, 0), d("5", "Butter Chicken", 260, 0, "nonveg", false)];
    expect(pickSwap(menu, "1", "milder")?.dish_id).toBe("2");
    expect(pickSwap(menu, "1", "cheaper")?.dish_id).toBe("4");
    expect(pickSwap(menu, "3", "cheaper")).toBeNull();
  });
  it("tells the model which language to answer in", () => {
    expect(replyHint("remove it please")).toMatch(/English/);
    expect(replyHint("isko hata do")).toMatch(/Hinglish/);
    expect(replyHint("इसे हटा दो")).toMatch(/Devanagari/);
    expect(replyHint("2")).toBe("");
  });
});
