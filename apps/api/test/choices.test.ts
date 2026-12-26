import { describe, expect, it } from "vitest";
import { choiceIndex, pickOptions, wantsOptions, wantsSwap } from "../src/agent/choices.js";
import { saysEggetarian, toMenuWords } from "../src/agent/dish-words.js";
import { inUserLanguage } from "../src/agent/language.js";

const dish = (dish_id: string, name: string, price_inr: number, rating: number) => ({ dish_id, name, price_inr, rating, eta_minutes: 30 });
const results = [
  { name: "Dosa Point 32", dishes: [dish("D1", "Fish Fry (Combo)", 395, 4.8), dish("D2", "Fish Fry (Combo)", 395, 3.6), dish("D3", "Fish Fry (Large)", 494, 3.3)] },
  { name: "Tadka Cafe 56", dishes: [dish("D4", "Fish Fry", 471, 4.7), dish("D5", "Fish Fry (Combo)", 706, 3.5), dish("D6", "Paneer Tikka", 200, 5)] },
];

describe("options for a named dish", () => {
  it("offers each restaurant's best, without duplicate names, within budget", () => {
    expect(pickOptions(results, "fish", 1000).map((o) => o.dish_id)).toEqual(["D1", "D3", "D4", "D5"]);
    expect(pickOptions(results, "fish fries", 400)).toEqual([]);
    expect(pickOptions(results, "fish", 400).map((o) => o.dish_id)).toEqual(["D1"]);
  });
  it("leaves the choice with Genie only when the user handed it over", () => {
    const names = ["Tadka Cafe 56"];
    for (const t of ["I want fish under 1000", "मुझे फिश चाहिए 1000 के अंदर में", "chicken biryani for two"]) expect(wantsOptions(t, names), t).toBe(true);
    for (const t of ["order the best fish", "cheapest dosa", "fish from anywhere nice", "tadka cafe fish fry", "सबसे अच्छी फिश"]) expect(wantsOptions(t, names), t).toBe(false);
  });
  it("reads a position and nothing more", () => {
    for (const [t, i] of [["2", 1], ["the second one", 1], ["doosra wala", 1], ["पहला", 0], ["number 3 please", 2]] as const) expect(choiceIndex(t, 5), t).toBe(i);
    for (const t of ["2 biryanis", "haan", "not the first one", "first or second", "5"]) expect(choiceIndex(t, 4), t).toBeNull();
  });
  it("answers in one language", () => {
    expect(inUserLanguage("मुझे फिश चाहिए", "en", "hing", "hi")).toBe("hi");
    expect(inUserLanguage("mujhe fish chahiye", "en", "hing", "hi")).toBe("hing");
    expect(inUserLanguage("I want fish", "en", "hing", "hi")).toBe("en");
  });
});

describe("dish names as people say them", () => {
  it("become the menu's spelling", () => {
    for (const t of ["अंडा बिरयानी", "anda biryani", "Egg Biryani"]) expect(toMenuWords(t)).toBe("egg biryani");
    expect(toMenuWords("मसाला डोसा")).toBe("masala dosa");
    expect(toMenuWords("something cheesy")).toBe("something cheesy");
  });
  it("do not turn a non-vegetarian into an eggetarian", () => {
    expect(saysEggetarian("mujhe anda biryani khana hai")).toBe(false);
    expect(saysEggetarian("I'm eggetarian today")).toBe(true);
  });
});

describe("spoken picks and cart replacement", () => {
  it("accepts a spoken request to pack an option without accepting a negation or changing its quantity", () => {
    for (const phrase of ["चौथ वाला पैक कर दो", "चौथा वाला पैक कर दीजिए", "चौथे वाले पैक करो", "चार वाला पैक कर दो", "chautha wala pack kar do", "4 वाला पैक कर दो"]) {
      expect(choiceIndex(phrase, 5), phrase).toBe(3);
    }
    for (const phrase of ["चौथ वाला पैक मत करो", "चौथ वाला पैक कर दो लेकिन दो प्लेट", "चौथ वाला पैक कर दो और दूसरा भी", "चार प्लेट पैक कर दो", "पैक कर दो", "no fourth one"]) {
      expect(choiceIndex(phrase, 5), phrase).toBeNull();
    }
    expect(choiceIndex("चौथ वाला पैक कर दो", 3)).toBeNull();
  });
  it("understands clipped or counted positions", () => {
    for (const [t, i] of [["चौथ", 3], ["चार", 3], ["four", 3], ["number तीन", 2], ["चौथा वाला ऐड कर दो", 3]] as const) expect(choiceIndex(t, 5), t).toBe(i);
    for (const t of ["दो बिरयानी", "कर दो", "चार लोग के लिए"]) expect(choiceIndex(t, 5), t).toBeNull();
  });
  it("replaces only when asked to, for that dish", () => {
    const dish = "Hyderabadi Chicken Biryani";
    for (const t of ["नया रेस्टोरेंट वाला ऐड कर दो चिकन बिरयानी और आर्डर कर दो", "clear the cart and add it", "naya wala add karo"]) expect(wantsSwap(t, dish), t).toBe(true);
    for (const t of ["नया वाला मत करो", "add a new paneer dish", "don't clear my cart", "कुछ और दिखाओ"]) expect(wantsSwap(t, dish), t).toBe(false);
  });
});
