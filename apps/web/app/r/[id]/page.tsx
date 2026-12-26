"use client";
import { useQuery } from "@tanstack/react-query";
import { Clock, MapPin, ShieldAlert, Star, Users } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import BackLink from "@/components/BackLink";
import { CartPanel } from "@/components/CartPanel";
import { DishArt } from "@/components/DishArt";
import DishCard from "@/components/DishCard";
import { Button, Chip, DishSkeletons, Empty, Notice, Skeleton } from "@/components/ui";
import { ApiError, api, type Menu } from "@/lib/api";
import { useMe } from "@/lib/hooks";

export default function RestaurantPage() {
  const { id } = useParams<{ id: string }>(); const router = useRouter();
  const me = useMe(); const user = me.data;
  const menu = useQuery({ queryKey: ["menu", id, user?.user_id], enabled: !!user, retry: false, queryFn: () => api.tool<Menu>("get_menu", { restaurant_id: id }) });
  const [grpErr, setGrpErr] = useState<string | null>(null); const [grpBusy, setGrpBusy] = useState(false);
  const startGroup = async () => {
    setGrpBusy(true); setGrpErr(null);
    try { const g = await api.post<{ group_id: string; join_token: string }>("/api/groups", { restaurant_id: id }); sessionStorage.setItem(`tg.invite.${g.group_id}`, g.join_token); router.push(`/groups/${g.group_id}`); }
    catch (e) { setGrpErr((e as Error).message); setGrpBusy(false); }
  };
  const [show, setShow] = useState<"eligible" | "all">("eligible");

  const grouped = useMemo(() => {
    const items = menu.data?.menu ?? [];
    const visible = show === "eligible" ? items.filter((d) => d.orderable) : items;
    return visible;
  }, [menu.data, show]);

  if (me.isLoading) return <Skeleton className="h-64" />;
  if (!user) return <Empty icon={<ShieldAlert />} title="Log in to see the menu" action={<Link href={`/login?next=/r/${id}`}><Button>Log in</Button></Link>}>Menus are personalised so we can show you exactly which dishes fit your diet and allergens.</Empty>;
  if (menu.isError) {
    const e = menu.error as ApiError;
    return <Empty icon={<ShieldAlert />} title={e.status === 404 ? "We couldn't find that restaurant" : "Couldn't load the menu"} action={<Button variant="secondary" onClick={() => router.push("/")}>Back to restaurants</Button>}>{e.message}</Empty>;
  }
  const r = menu.data?.restaurant; const items = menu.data?.menu ?? [];
  const blockedCount = items.filter((d) => !d.orderable).length;
  const wrongCity = r && r.city !== user.profile.city;

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <div className="min-w-0 space-y-6">
        <div className="-mb-4"><BackLink href="/">All restaurants</BackLink></div>
        {!r ? <Skeleton className="h-72" /> : (
          <header className="overflow-hidden rounded-card border border-line bg-paper shadow-card">
            <DishArt cuisine={r.cuisine} className="h-28 w-full" size={44} />
            <div className="p-5">
              <h1 className="text-3xl font-extrabold">{r.name}</h1>
              <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                <span>{r.cuisine} · {"₹".repeat(r.price_band)}</span>
                <span className="inline-flex items-center gap-1"><Star className="size-4 fill-saffron text-saffron" aria-hidden />{r.rating.toFixed(1)}</span>
                <span className="inline-flex items-center gap-1"><MapPin className="size-4" aria-hidden />{r.city}</span>
                <span className="inline-flex items-center gap-1"><Clock className="size-4" aria-hidden />{r.open_hours}</span>
                <span className={r.is_open ? "font-semibold text-leaf" : "font-semibold text-chili"}>{r.is_open ? "Open now" : "Closed right now"}</span>
              </p>
              {r.is_open && !wrongCity && <div className="mt-4"><Button variant="secondary" onClick={startGroup} loading={grpBusy}><Users className="size-4" aria-hidden />Order together</Button><p className="mt-1 text-xs text-muted">Invite friends to one shared order. Every dish must be safe for everyone.</p>{grpErr && <Notice tone="error" className="mt-2">{grpErr}</Notice>}</div>}
              {!r.is_open && <Notice tone="warn" className="mt-3" title="This restaurant is closed">You can look around, but it can't accept orders until it opens.</Notice>}
              {wrongCity && <Notice tone="warn" className="mt-3" title={`Not in your city`}>This restaurant is in {r.city}; you deliver to {user.profile.city}, so its dishes can't be ordered.</Notice>}
            </div>
          </header>
        )}

        <div className="sticky top-16 z-20 -mx-2 flex flex-wrap items-center justify-between gap-3 rounded-b-xl bg-cream px-2 py-2">
          <h2 className="text-xl font-bold">Menu{menu.data && <span className="ml-2 text-base font-medium text-muted">{items.length - blockedCount} of {items.length} fit your rules</span>}</h2>
          {blockedCount > 0 && <div className="flex gap-2"><Chip active={show === "eligible"} onClick={() => setShow("eligible")}>Fits me</Chip><Chip active={show === "all"} onClick={() => setShow("all")}>Show all ({items.length})</Chip></div>}
        </div>

        {menu.isLoading ? <DishSkeletons count={6} />
          : grouped.length === 0 ? <Empty icon={<ShieldAlert />} title="Nothing here fits your rules" action={blockedCount ? <Button variant="secondary" onClick={() => setShow("all")}>See why dishes are blocked</Button> : undefined}>We won't show you dishes that conflict with your diet or allergens as orderable.</Empty>
          : <div className="stagger grid gap-3 sm:grid-cols-2">{grouped.map((d) => <DishCard key={d.dish_id} dish={d} restaurantId={id} restaurantName={r?.name ?? ""} loggedIn onNeedLogin={() => router.push(`/login?next=/r/${id}`)} />)}</div>}
      </div>

      <aside className="hidden lg:block" aria-label="Your cart">
        <div className="sticky top-24 h-[calc(100dvh-8rem)] overflow-hidden rounded-card border border-line bg-paper shadow-card"><h2 className="border-b border-line px-5 py-4 text-xl font-bold">Your cart</h2><div className="h-[calc(100%-4.2rem)]"><CartPanel /></div></div>
      </aside>
    </div>
  );
}
