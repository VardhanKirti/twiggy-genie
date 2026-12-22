export const inr = (v: number) => "₹" + (Number.isInteger(v) ? v.toLocaleString("en-IN") : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
export const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export const STATUS_LABEL: Record<string, string> = {
  PLACED: "Order placed", ACCEPTED: "Restaurant accepted", PREPARING: "Preparing your food", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled",
};
export const BLOCK_LABEL: Record<string, string> = {
  DIET_VIOLATION: "Not in your diet", ALLERGEN_VIOLATION: "Contains your allergen", RESTAURANT_CLOSED: "Restaurant closed", CITY_MISMATCH: "Outside your city", METADATA_INVALID: "Safety data missing",
};
export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
