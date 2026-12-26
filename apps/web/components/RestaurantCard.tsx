"use client";
import { Clock, Star } from "lucide-react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { api, type CatalogRestaurant, type Menu } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { cn } from "@/lib/format";
import { DishArt } from "./DishArt";

export default function RestaurantCard({ r }: { r: CatalogRestaurant }) {
  const qc = useQueryClient(); const user = useMe().data;
  // Start reading the menu as soon as a finger or pointer lands on the card, so the page opens with its dishes.
  const warm = () => { if (user) void qc.prefetchQuery({ queryKey: ["menu", r.restaurant_id, user.user_id], queryFn: () => api.tool<Menu>("get_menu", { restaurant_id: r.restaurant_id }), staleTime: 15_000 }); };
  return (
    <Link onPointerEnter={warm} onTouchStart={warm} onFocus={warm} data-cuisine={r.cuisine} href={`/r/${r.restaurant_id}`} className={cn("tile group block overflow-hidden rounded-card border border-line bg-paper shadow-card transition duration-200 hover:-translate-y-1 hover:border-leaf/40 hover:shadow-lg active:translate-y-0")}>
      <div className="relative">
        <DishArt cuisine={r.cuisine} className="h-32 w-full [&>svg]:transition-transform [&>svg]:duration-300 group-hover:[&>svg]:scale-125" size={40} />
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
