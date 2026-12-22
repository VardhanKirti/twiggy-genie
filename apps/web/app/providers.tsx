"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";

const CartUi = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} });
export const useCartUi = () => useContext(CartUi);

export default function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2 } },
  }));
  const [open, setOpen] = useState(false);
  return (
    <QueryClientProvider client={qc}>
      <MotionConfig reducedMotion="user"><CartUi.Provider value={{ open, setOpen }}>{children}</CartUi.Provider></MotionConfig>
    </QueryClientProvider>
  );
}
