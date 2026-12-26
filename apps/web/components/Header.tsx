"use client";
import { useQueryClient } from "@tanstack/react-query";
import { History, LogOut, Sparkles, MapPin, ShoppingBag, User } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCartUi } from "@/app/providers";
import { api } from "@/lib/api";
import { forgetChat } from "@/lib/chat-store";
import { cartSummary, useActiveGroup, useCart, useGroupLive, useMe } from "@/lib/hooks";
import { Wordmark } from "./Logo";
import ThemeSwitch from "./ThemeSwitch";
import { Button } from "./ui";

export default function Header() {
  const me = useMe(); const user = me.data;
  const cart = useCart(!!user); const { setOpen } = useCartUi();
  const qc = useQueryClient(); const router = useRouter(); const path = usePathname();
  const shared = useActiveGroup(!!user).data; useGroupLive(shared?.group_id);
  const { count } = cartSummary(cart.data, shared);
  const link = (href: string, label: string, icon: React.ReactNode) => (
    <Link href={href} aria-label={label} aria-current={path === href || path.startsWith(href + "/") ? "page" : undefined}
      className="hidden min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-semibold transition-colors hover:bg-sage/70 md:inline-flex md:px-3 aria-[current=page]:bg-sage aria-[current=page]:text-leaf-dark">{icon}<span className="hidden md:inline">{label}</span></Link>
  );
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-cream/95">
      <a href="#main" className="skip-link">Skip to content</a>
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-0.5 px-3 sm:gap-2 sm:px-6">
        <Link href="/" aria-label="Twiggy Genie home" className="brand mr-auto inline-flex min-h-11 items-center rounded-lg"><Wordmark /></Link>
        {user && (
          <span className="mr-1 hidden items-center gap-1 rounded-full bg-paper px-3 py-1.5 text-xs font-medium text-muted ring-1 ring-line sm:inline-flex" title={user.profile.address}>
            <MapPin className="size-3.5 text-leaf" aria-hidden />Delivering to {user.profile.city}
          </span>
        )}
        <ThemeSwitch />
        {user ? (
          <>
            {link("/genie", "Genie", <Sparkles className="size-5 text-saffron" aria-hidden />)}
            {link("/orders", "Orders", <History className="size-5" aria-hidden />)}
            {link("/profile", "Profile", <User className="size-5" aria-hidden />)}
            <button type="button" onClick={() => setOpen(true)} aria-label={`Open cart, ${count} item${count === 1 ? "" : "s"}`}
              className="relative ml-1 inline-flex min-h-11 items-center gap-2 rounded-xl bg-ink px-3 text-sm font-semibold text-white hover:bg-leaf-dark">
              <ShoppingBag className="size-5" aria-hidden /><span className="hidden sm:inline">Cart</span>
              {count > 0 && <span key={count} className="pop absolute -right-1.5 -top-1.5 grid min-w-5 place-items-center rounded-full bg-saffron px-1.5 text-xs font-bold text-ink ring-2 ring-cream sm:static sm:ring-0" aria-hidden>{count}</span>}
            </button>
            <button type="button" aria-label="Log out" title="Log out" className="hidden size-11 shrink-0 place-items-center rounded-xl hover:bg-sage/70 sm:grid"
              onClick={async () => { await api.post("/api/auth/logout"); forgetChat(); qc.clear(); router.push("/"); router.refresh(); }}><LogOut className="size-5" aria-hidden /></button>
          </>
        ) : me.isLoading ? null : (
          <>
            <Link href="/login" className="whitespace-nowrap inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold hover:bg-sage/70">Log in</Link>
            <Link href="/signup"><Button className="whitespace-nowrap">Sign up</Button></Link>
          </>
        )}
      </div>
    </header>
  );
}
