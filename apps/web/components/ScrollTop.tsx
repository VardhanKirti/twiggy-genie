"use client";
import { ArrowUp } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/** Only on the long browsing pages, so it never sits on top of a checkout or chat control. */
export default function ScrollTop() {
  const path = usePathname(); const [far, setFar] = useState(false);
  useEffect(() => {
    // Offered only while heading back up, so it doesn't sit over an Add button during browsing.
    let y = window.scrollY;
    const onScroll = () => { if (Math.abs(window.scrollY - y) < 6) return; setFar(window.scrollY > 900 && window.scrollY < y); y = window.scrollY; };
    setFar(false); window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [path]);
  if (!far || !(path === "/" || path.startsWith("/r/"))) return null;
  return (
    <button type="button" aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      className="pop fixed bottom-[calc(var(--tabbar)+5rem)] right-4 z-20 grid size-11 place-items-center rounded-full border border-line bg-paper shadow-card hover:bg-sage lg:bottom-4">
      <ArrowUp className="size-5" aria-hidden />
    </button>
  );
}
