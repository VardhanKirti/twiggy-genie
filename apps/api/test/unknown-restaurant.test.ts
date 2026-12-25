import { describe, expect, it } from "vitest";
import { unknownRestaurant } from "../src/agent/unknown-restaurant.js";

const all = [{ name: "Spice House 64", city: "Hyderabad" }, { name: "Dosa Junction 7", city: "Bengaluru" }];

describe("naming a restaurant that does not deliver here", () => {
  it("is caught, whether it does not exist or is in another city", () => {
    expect(unknownRestaurant("order from Spice House 7, whatever they recommend", all, "Bengaluru")).toBe("Spice House 7");
    expect(unknownRestaurant("spice house 64 se mangao", all, "Bengaluru")).toBe("Spice House 64");
  });
  it("leaves local restaurants and ordinary requests alone", () => {
    expect(unknownRestaurant("order from dosa junction 7", all, "Bengaluru")).toBeNull();
    expect(unknownRestaurant("spice house 64 please", all, "Hyderabad")).toBeNull();
    expect(unknownRestaurant("something spicy under 300", all, "Bengaluru")).toBeNull();
  });
});
