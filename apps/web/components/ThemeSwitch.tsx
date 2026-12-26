"use client";
import { Check, Moon, Palette, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const PALETTES = [
  { id: "garden", label: "Garden", swatch: "linear-gradient(135deg,#1f6b45,#f2a93b)" },
  { id: "mango", label: "Mango", swatch: "linear-gradient(135deg,#a4470c,#ffc23d)" },
  { id: "berry", label: "Berry", swatch: "linear-gradient(135deg,#8b2a6c,#ff9ec4)" },
  { id: "ocean", label: "Ocean", swatch: "linear-gradient(135deg,#0f6074,#5fd6c4)" },
] as const;

const save = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode: the choice lasts for this visit */ } };

/** Light/dark switch and colour palette. Presentation only; the choice stays in this browser. */
export default function ThemeSwitch() {
  const [dark, setDark] = useState(false); const [palette, setPalette] = useState("garden");
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const d = document.documentElement.dataset; setDark(d.theme === "dark"); setPalette(d.palette ?? "garden"); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  /** Cross-fades the whole page where the browser can; switches at once elsewhere or with reduced motion. */
  const apply = (change: () => void) => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) doc.startViewTransition(change);
    else change();
  };
  const toggle = () => {
    const next = !dark; setDark(next); save("tg.theme", next ? "dark" : "light");
    apply(() => { document.documentElement.dataset.theme = next ? "dark" : "light"; });
  };
  const pick = (id: string) => { setPalette(id); save("tg.palette", id); setOpen(false); apply(() => { document.documentElement.dataset.palette = id; }); };

  return (
    <div ref={box} className="relative flex items-center">
      <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" title={dark ? "Switch to light mode" : "Switch to dark mode"} onClick={toggle}
        className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-sage/70">
        <span key={String(dark)} className="spin-in">{dark ? <Moon className="size-5 text-saffron" aria-hidden /> : <Sun className="size-5 text-saffron" aria-hidden />}</span>
      </button>
      <button type="button" aria-label="Choose colours" aria-expanded={open} title="Choose colours" onClick={() => setOpen(!open)}
        className="hidden size-11 shrink-0 place-items-center rounded-xl hover:bg-sage/70 min-[400px]:grid"><Palette className="size-5" aria-hidden /></button>
      {open && (
        <ul className="rise absolute right-0 top-12 z-50 w-44 rounded-2xl border border-line bg-paper p-1.5 shadow-card">
          {PALETTES.map((p) => (
            <li key={p.id}>
              <button type="button" aria-pressed={palette === p.id} onClick={() => pick(p.id)} className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2 text-sm font-semibold hover:bg-sage/70">
                <span aria-hidden className="size-6 rounded-full ring-1 ring-line" style={{ background: p.swatch }} />
                <span className="flex-1 text-left">{p.label}</span>{palette === p.id && <Check className="size-4 text-leaf" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
