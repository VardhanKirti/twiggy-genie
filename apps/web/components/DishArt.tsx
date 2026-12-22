import { CookingPot, Cookie, Fish, IceCreamBowl, Salad, Soup, UtensilsCrossed, Wheat, type LucideIcon } from "lucide-react";

/** Honest placeholder art: the dataset has no photographs, so we show a labelled cuisine illustration instead of faking food photos. */
const ART: Record<string, { icon: LucideIcon; from: string; to: string }> = {
  "South Indian": { icon: Wheat, from: "#f2a93b", to: "#d97a1f" },
  "North Indian": { icon: CookingPot, from: "#c8472b", to: "#8e2a17" },
  Chinese: { icon: Soup, from: "#2f7d4f", to: "#134a2f" },
  "Street Food": { icon: UtensilsCrossed, from: "#d9822b", to: "#a4551a" },
  Healthy: { icon: Salad, from: "#5fae6b", to: "#2f7d4f" },
  Seafood: { icon: Fish, from: "#2b7fa8", to: "#1c5f8a" },
  Biryani: { icon: CookingPot, from: "#e0a02b", to: "#b8741a" },
  Desserts: { icon: IceCreamBowl, from: "#d9709a", to: "#a8456f" },
};
export function DishArt({ cuisine, className = "", size = 28 }: { cuisine: string; className?: string; size?: number }) {
  const a = ART[cuisine] ?? { icon: Cookie, from: "#8a9a8f", to: "#55635a" };
  const Icon = a.icon;
  return (
    <div className={`tile-grain relative grid place-items-center overflow-hidden text-white ${className}`} style={{ background: `linear-gradient(135deg, ${a.from}, ${a.to})` }} role="img" aria-label={`${cuisine} illustration`}>
      <Icon size={size} strokeWidth={1.6} aria-hidden />
    </div>
  );
}
