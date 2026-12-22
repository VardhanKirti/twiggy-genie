/** Order lifecycle: the only legal transitions. Anything else is rejected. */
export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const TERMINAL: readonly OrderStatus[] = ["DELIVERED", "CANCELLED"];
export const FORWARD: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED", ACCEPTED: "PREPARING", PREPARING: "OUT_FOR_DELIVERY", OUT_FOR_DELIVERY: "DELIVERED",
};
/** Cancellation policy: allowed until the kitchen starts cooking. */
export const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];
export const isTerminal = (s: string): boolean => (TERMINAL as readonly string[]).includes(s);
export const canTransition = (from: OrderStatus, to: OrderStatus): boolean =>
  FORWARD[from] === to || (to === "CANCELLED" && CANCELLABLE.includes(from));

/** Simulated stage durations in seconds at SIM_SPEED=1 (prep/travel come from the order itself). */
export const STAGE_SECONDS = { PLACED: 45, ACCEPTED: 60 } as const;
