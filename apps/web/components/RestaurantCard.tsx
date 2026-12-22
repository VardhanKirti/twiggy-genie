import { Clock, Star } from "lucide-react";
import Link from "next/link";
import type { CatalogRestaurant } from "@/lib/api";
import { cn } from "@/lib/format";
import { DishArt } from "./DishArt";

export default function RestaurantCard({ r }: { r: CatalogRestaurant }) {
  return (
    <Link href={`/r/${r.restaurant_id}`} className={cn("group block overflow-hidden rounded-card border border-line bg-paper shadow-card transition hover:-translate-y-0.5 hover:border-leaf/40",)}>
      <div className="relative">
        <DishArt cuisine={r.cuisine} className="h-32 w-full" size={40} />
        {!r.is_open && <span className="absolute inset-0 grid place-items-center bg-ink/60 text-sm font-bold uppercase tracking-wider text-white">Closed right now</span>}
      </div>
      <div className="p-4">
        <h3 className="truncate text-lg font-bold group-hover:text-leaf">{r.name}</h3>
        <p className="text-sm text-muted">{r.cuisine} · <span aria-hidden>{"₹".repeat(r.price_band)}</span><span className="sr-only">price level {r.price_band} of 3</span></p>
        <div className="mt-3 flex items-center gap-3 text-sm">
          <span className="inline-flex items-center gap-1 rounded-lg bg-leaf px-2 py-0.5 font-bold text-white"><Star className="size-3.5 fill-white" aria-hidden />{r.rating.toFixed(1)}<span className="sr-only"> out of 5</span></span>
          <span className="inline-flex items-center gap-1 text-muted"><Clock className="size-3.5" aria-hidden />{r.is_open ? "Open" : "Closed"}</span>
        </div>
      </div>
    </Link>
  );
}
