"use client";
import { History, House, Sparkles, User } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMe } from "@/lib/hooks";
import { cn } from "@/lib/format";

const TABS = [
  { href: "/", label: "Home", icon: House },
  { href: "/genie", label: "Genie", icon: Sparkles },
  { href: "/orders", label: "Orders", icon: History },
  { href: "/profile", label: "Profile", icon: User },
];

/** Phone navigation within thumb reach. From md up the header carries the same links. */
export default function TabBar() {
  const me = useMe(); const path = usePathname();
  if (!me.data) return null;
  return (
    <nav aria-label="Main" className="tabbar fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden">
      <ul className="mx-auto grid max-w-md grid-cols-4">
        {TABS.map(({ href, label, icon: Icon }) => {
          const on = href === "/" ? path === "/" || path.startsWith("/r/") : path === href || path.startsWith(href + "/");
          return (
            <li key={href}>
              <Link href={href} aria-current={on ? "page" : undefined} className={cn("flex h-[3.75rem] flex-col items-center justify-center gap-0.5 text-xs font-semibold", on ? "text-leaf-dark" : "text-muted")}>
                <span className={cn("grid h-7 w-14 place-items-center rounded-full transition-colors", on && "pop bg-sage")}><Icon className="size-5" aria-hidden /></span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
