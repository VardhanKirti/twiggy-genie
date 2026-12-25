/**
 * Catalogue restaurants are named "<words> <number>". If the message names one of those families with a number that
 * does not exist in the delivery city, returns that name; otherwise null. Exact matching only: nothing is guessed.
 */
export function unknownRestaurant(text: string, all: readonly { name: string; city: string }[], city: string): string | null {
  const families = new Set(all.map((r) => r.name.replace(/\s+\d+$/, "")));
  const here = new Set(all.filter((r) => r.city === city).map((r) => r.name.toLowerCase()));
  for (const family of families) {
    const m = new RegExp(`(?<![\\p{L}])${family}\\s+(\\d{1,3})(?![\\d.]|\\s*(?:rs|rupees|min|₹))`, "iu").exec(text);
    if (m && !here.has(`${family} ${m[1]}`.toLowerCase())) return `${family} ${m[1]}`;
  }
  return null;
}
