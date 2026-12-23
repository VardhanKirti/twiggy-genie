"use client";
import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type Preferences } from "@/lib/api";
import { qk } from "@/lib/hooks";
import { Button } from "./ui";

/**
 * G2 on the home screen: "your usual from X?", built only from the user's real past orders.
 * Renders nothing with no past orders, or when history memory is switched off. It never adds to the cart.
 */
export default function UsualPrompt({ userId }: { userId: string }) {
  const router = useRouter();
  // Re-read on every visit: an order placed moments ago must show up.
  const q = useQuery({ queryKey: qk.prefs, refetchOnMount: "always", queryFn: () => api.get<Preferences>("/api/preferences") });
  const key = `tg.usual.dismissed.${userId}`;
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { try { setDismissed(sessionStorage.getItem(key) === "1"); } catch { /* storage blocked: just show it */ } }, [key]);

  const usual = q.data?.inferred?.usual_dishes[0]; // already sorted by how much it was ordered
  if (!usual || dismissed) return null;
  const dismiss = () => { setDismissed(true); try { sessionStorage.setItem(key, "1"); } catch { /* ignore */ } };
  return (
    <section aria-labelledby="usual-h" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-paper p-4 shadow-card sm:p-5">
      <div className="min-w-0">
        <h2 id="usual-h" className="flex items-center gap-2 text-xl font-bold"><History className="size-5 shrink-0 text-saffron" aria-hidden />Your usual from {usual.restaurant}?</h2>
        <p className="text-sm text-muted">You&apos;ve ordered {usual.name} there before.</p>
      </div>
      <div className="flex gap-2">
        <Button onClick={() => router.push(`/r/${usual.restaurant_id}`)}>Yes, show me</Button>
        <Button variant="secondary" onClick={dismiss}>Not now</Button>
      </div>
    </section>
  );
}
