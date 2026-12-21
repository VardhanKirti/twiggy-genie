import type { Diet } from "./types.js";

/** Higher = stricter. Used so a request can tighten, never loosen, a profile. */
const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

export const stricterDiet = (a: Diet, b: Diet): Diet => (STRICTNESS[a] >= STRICTNESS[b] ? a : b);

/**
 * Diet compatibility. Returns false (fail closed) for any unknown metadata.
 * veg → veg only; jain → veg AND jain_friendly===true; eggetarian → veg|egg; nonveg → any valid type.
 */
export function dietAllows(diet: Diet, vegType: string, jainFriendly: boolean | null): boolean {
  if (vegType !== "veg" && vegType !== "egg" && vegType !== "nonveg") return false;
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return vegType === "veg" || vegType === "egg";
    case "veg": return vegType === "veg";
    case "jain": return vegType === "veg" && jainFriendly === true;
  }
}
