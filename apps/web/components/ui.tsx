"use client";
import { Flame, Loader2 } from "lucide-react";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/format";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "saffron" | "inverse";
const V: Record<Variant, string> = {
  primary: "bg-leaf text-white hover:bg-leaf-dark disabled:bg-leaf/50",
  secondary: "bg-paper text-ink border border-line hover:bg-sage/60 disabled:opacity-50",
  ghost: "text-ink hover:bg-sage/70 disabled:opacity-50",
  danger: "bg-chili text-white hover:bg-chili/90 disabled:bg-chili/50",
  saffron: "bg-saffron text-ink hover:brightness-95 disabled:opacity-50",
  inverse: "bg-transparent text-cream ring-1 ring-cream/50 hover:bg-cream/10",
};
export function Button({ variant = "primary", loading, className, children, disabled, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  return (
    <button {...p} disabled={disabled || loading}
      className={cn("inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed", V[variant], className)}>
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}{children}
    </button>
  );
}

export function Chip({ active, onClick, children, className }: { active?: boolean; onClick?: () => void; children: ReactNode; className?: string }) {
  const base = "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors";
  const tone = active ? "border-leaf bg-leaf text-white" : "border-line bg-paper text-ink hover:border-leaf/50";
  return onClick
    ? <button type="button" aria-pressed={!!active} onClick={onClick} className={cn(base, tone, className)}>{children}</button>
    : <span className={cn(base, tone, className)}>{children}</span>;
}

export function Skeleton({ className }: { className?: string }) { return <div aria-hidden className={cn("skeleton", className)} />; }

export function CardSkeletons({ count, className = "" }: { count: number; className?: string }) {
  return (
    <div aria-hidden className={cn("grid gap-4 sm:grid-cols-2 xl:grid-cols-3", className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="overflow-hidden rounded-card border border-line bg-paper">
          <div className="skeleton h-32 !rounded-none" />
          <div className="space-y-2.5 p-4"><div className="skeleton h-5 w-2/3" /><div className="skeleton h-4 w-1/3" /><div className="skeleton h-6 w-1/2" /></div>
        </div>
      ))}
    </div>
  );
}

export function DishSkeletons({ count, className = "" }: { count: number; className?: string }) {
  return (
    <div aria-hidden className={cn("grid gap-3 sm:grid-cols-2", className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-card border border-line bg-paper p-4">
          <div className="flex justify-between gap-3"><div className="skeleton h-5 w-3/5" /><div className="skeleton h-5 w-12" /></div>
          <div className="skeleton h-4 w-2/3" /><div className="skeleton mt-4 h-11" />
        </div>
      ))}
    </div>
  );
}

export function Notice({ tone = "info", title, children, className }: { tone?: "info" | "warn" | "error" | "ok"; title?: string; children?: ReactNode; className?: string }) {
  const T = { info: "bg-sky-soft border-sky/25 text-ink", warn: "bg-saffron-soft border-saffron/50 text-ink", error: "bg-chili-soft border-chili/30 text-ink", ok: "bg-sage border-leaf/25 text-ink" }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("rise rounded-xl border p-3.5 text-sm", T, className)}>
      {title && <p className="font-semibold">{title}</p>}{children && <div className={title ? "mt-0.5" : ""}>{children}</div>}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rise mx-auto flex max-w-md flex-col items-center rounded-card border border-dashed border-line bg-paper/70 px-6 py-12 text-center">
      <div className="mb-3 grid size-14 place-items-center rounded-2xl bg-sage text-leaf" aria-hidden>{icon}</div>
      <h2 className="text-xl font-bold">{title}</h2>
      {children && <p className="mt-1 text-sm text-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** FSSAI-style dietary mark with a text alternative (colour is never the only signal). */
export function DietMark({ type, jain }: { type: "veg" | "egg" | "nonveg"; jain?: boolean }) {
  const c = type === "veg" ? "#1f8a4c" : type === "egg" ? "#d29a00" : "#a8321b";
  const label = type === "veg" ? (jain ? "Vegetarian, Jain-friendly" : "Vegetarian") : type === "egg" ? "Contains egg" : "Non-vegetarian";
  return (
    <span className="inline-flex items-center gap-1" title={label}>
      <svg width="16" height="16" viewBox="0 0 16 16" role="img" aria-label={label}>
        <rect x="1" y="1" width="14" height="14" rx="2.5" fill="#fff" stroke={c} strokeWidth="1.6" />
        {type === "nonveg" ? <path d="M8 4.2 12 11.4H4Z" fill={c} /> : <circle cx="8" cy="8" r="3.2" fill={c} />}
      </svg>
      {jain && <span className="rounded bg-sage px-1 text-[10px] font-bold uppercase text-leaf-dark">Jain</span>}
    </span>
  );
}

export function Spice({ level }: { level: number }) {
  if (level <= 0) return <span className="text-xs text-muted">Mild</span>;
  return (
    <span className="inline-flex items-center gap-0.5 text-chili" title={`Spice level ${level} of 5`} role="img" aria-label={`Spice level ${level} of 5`}>
      {Array.from({ length: 5 }, (_, i) => <Flame key={i} className={cn("size-3.5", i < level ? "fill-chili" : "opacity-25")} aria-hidden />)}
    </span>
  );
}

/** Native <dialog>: focus trap, Esc to close and inert background come from the platform. */
export function Modal({ open, onClose, title, children, side = false, labelledBy }: { open: boolean; onClose: () => void; title: string; children: ReactNode; side?: boolean; labelledBy?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const pos = side
    ? "m-0 ml-auto h-dvh max-h-none w-full max-w-md rounded-none max-sm:mt-auto max-sm:h-[90dvh] max-sm:max-w-none max-sm:rounded-t-card sm:rounded-l-card"
    : "m-auto w-[min(32rem,calc(100vw-2rem))] rounded-card max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none";
  return (
    <dialog ref={ref} data-side={side || undefined} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} aria-label={labelledBy ? undefined : title} aria-labelledby={labelledBy}
      className={cn("bg-paper p-0 text-ink shadow-2xl backdrop:bg-ink/45 backdrop:backdrop-blur-[2px]", pos)}>
      {open && children}
    </dialog>
  );
}
