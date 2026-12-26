import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { CartDrawer, MobileCartBar } from "@/components/CartPanel";
import Header from "@/components/Header";
import ScrollTop from "@/components/ScrollTop";
import TabBar from "@/components/TabBar";
import "./globals.css";
import Providers from "./providers";

export const metadata: Metadata = {
  title: { default: "Twiggy Genie: food ordering you can trust", template: "%s · Twiggy Genie" },
  description: "Order food that respects your diet, allergens and budget. Every price, check and confirmation is verified by the server. Demo platform: delivery and payment are simulated.",
};

export const viewport: Viewport = { themeColor: "#faf5ea", viewportFit: "cover" };

/** Runs before first paint, so a dark-mode visitor never sees a white flash. */
const THEME_BOOT = `try{var d=document.documentElement,t=localStorage.getItem("tg.theme")||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");d.dataset.theme=t;d.dataset.palette=localStorage.getItem("tg.palette")||"garden"}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} /></head>
      <body>
        <Providers>
          <Header />
          <main id="main" className="mx-auto min-h-[calc(100dvh-11rem)] w-full max-w-7xl px-4 pb-[calc(7rem+var(--tabbar))] pt-6 sm:px-6">{children}</main>
          <footer className="border-t border-line px-4 pb-[calc(2rem+var(--tabbar))] pt-8 text-center text-xs text-muted">
            <p>Demo platform: no real food is ordered, delivered or paid for. Delivery times are simulated estimates. Allergen filters use catalogue metadata and are not a guarantee against cross-contamination.</p>
            <p className="mt-2"><a href="/try" className="inline-flex min-h-11 items-center px-2 font-semibold text-leaf underline">Try to break it</a><a href="/dev/evals" className="inline-flex min-h-11 items-center px-2 font-semibold text-leaf underline">Evaluation results</a></p>
          </footer>
          <CartDrawer />
          <MobileCartBar />
          <ScrollTop />
          <TabBar />
        </Providers>
      </body>
    </html>
  );
}
