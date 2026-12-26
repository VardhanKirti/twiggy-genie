import { Check, ChefHat, ClipboardCheck, PackageCheck, Receipt, Bike, XCircle } from "lucide-react";
import type { Order } from "@/lib/api";
import { clock, cn, STATUS_LABEL } from "@/lib/format";

const STEPS = [
  { s: "PLACED", icon: Receipt }, { s: "ACCEPTED", icon: ClipboardCheck }, { s: "PREPARING", icon: ChefHat }, { s: "OUT_FOR_DELIVERY", icon: Bike }, { s: "DELIVERED", icon: PackageCheck },
] as const;

export default function OrderTimeline({ order }: { order: Order }) {
  const at = new Map(order.timeline.map((t) => [t.status, t.at]));
  const cancelled = order.status === "CANCELLED";
  const idx = STEPS.findIndex((s) => s.s === order.status);
  const progress = Math.max(0, idx) * (100 / (STEPS.length - 1));
  return (
    <>
    {!cancelled && (
      <div aria-hidden className="relative mb-8 h-1.5 rounded-full bg-line">
        <div className="h-full rounded-full bg-leaf transition-[width] duration-700 ease-out" style={{ width: `${progress}%` }} />
        <span className="absolute top-1/2 grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-leaf bg-paper text-leaf transition-[left] duration-700 ease-out" style={{ left: `clamp(.875rem, ${progress}%, calc(100% - .875rem))` }}>
          {order.status === "DELIVERED" ? <PackageCheck className="size-4" /> : <Bike className="size-4" />}
        </span>
      </div>
    )}
    <ol className="relative space-y-0" aria-label="Order progress">
      {STEPS.map((st, i) => {
        const done = !cancelled && i < idx || (!cancelled && order.status === "DELIVERED");
        const current = !cancelled && i === idx && order.status !== "DELIVERED";
        const reached = at.has(st.s);
        const Icon = st.icon;
        return (
          <li key={st.s} className="relative flex gap-4 pb-7 last:pb-0" aria-current={current ? "step" : undefined}>
            {i < STEPS.length - 1 && <span aria-hidden className={cn("absolute left-[19px] top-10 h-[calc(100%-2.5rem)] w-0.5 transition-colors duration-700", done ? "bg-leaf" : "bg-line")} />}
            <span className={cn("relative grid size-10 shrink-0 place-items-center rounded-full border-2", done ? "border-leaf bg-leaf text-white" : current ? "pulse-ring border-leaf bg-paper text-leaf" : reached && cancelled ? "border-line bg-sage text-muted" : "border-line bg-paper text-muted")}>
              {done ? <Check className="pop size-5" aria-hidden /> : <Icon className="size-5" aria-hidden />}
            </span>
            <div className="pt-1.5">
              <p className={cn("font-semibold", !done && !current && "text-muted")}>{STATUS_LABEL[st.s]}</p>
              <p className="text-sm text-muted">{at.has(st.s) ? clock(at.get(st.s)!) : current ? "In progress…" : "Pending"}</p>
              <span className="sr-only">{done ? "Completed" : current ? "Current step" : "Not reached"}</span>
            </div>
          </li>
        );
      })}
      {cancelled && (
        <li className="flex gap-4 pt-7">
          <span className="grid size-10 shrink-0 place-items-center rounded-full border-2 border-chili bg-chili-soft text-chili"><XCircle className="size-5" aria-hidden /></span>
          <div className="pt-1.5"><p className="font-semibold text-chili">Cancelled</p><p className="text-sm text-muted">{at.has("CANCELLED") ? clock(at.get("CANCELLED")!) : ""}</p></div>
        </li>
      )}
    </ol>
    </>
  );
}
