import type { Metadata } from "next";
import type { ReactNode } from "react";
import { CartDrawer, MobileCartBar } from "@/components/CartPanel";
import Header from "@/components/Header";
import "./globals.css";
import Providers from "./providers";

export const metadata: Metadata = {
  title: { default: "Twiggy Genie: food ordering you can trust", template: "%s · Twiggy Genie" },
  description: "Order food that respects your diet, allergens and budget. Every price, check and confirmation is verified by the server. Demo platform: delivery and payment are simulated.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          <main id="main" className="mx-auto min-h-[calc(100dvh-11rem)] w-full max-w-7xl px-4 pb-28 pt-6 sm:px-6">{children}</main>
          <footer className="border-t border-line py-8 text-center text-xs text-muted">
            <p>Demo platform: no real food is ordered, delivered or paid for. Delivery times are simulated estimates. Allergen filters use catalogue metadata and are not a guarantee against cross-contamination.</p>
            <p className="mt-2"><a href="/try" className="inline-flex min-h-11 items-center px-2 font-semibold text-leaf underline">Try to break it</a><a href="/dev/evals" className="inline-flex min-h-11 items-center px-2 font-semibold text-leaf underline">Evaluation results</a></p>
          </footer>
          <CartDrawer />
          <MobileCartBar />
        </Providers>
      </body>
    </html>
  );
}
