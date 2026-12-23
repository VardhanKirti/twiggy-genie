/**
 * In-process hint: "an order may need advancing".
 *
 * The simulator worker used to query the database every second, forever. On a serverless Postgres that never lets the
 * database suspend (Neon's free plan gives 100 compute-hours a month, and an always-awake database uses about 186).
 * Now the worker asks this flag first and runs no query at all while nothing is in flight.
 *
 * Correctness does not depend on the flag: orders are also settled whenever they are read (`getOrder`, the SSE stream),
 * and the flag starts `true`, so one pass after every boot recovers orders left mid-flight by a restart.
 * A version counter closes the race "worker decides idle just as an order is placed".
 */
let pending = true;
let version = 0;

export const ordersMayBePending = (): boolean => pending;
export const activityVersion = (): number => version;

/** Call after any commit that creates an order that has a future transition. */
export function markOrdersActive(): void { pending = true; version++; }

/** Go idle only if no order was placed since `seen` was read. */
export function markOrdersIdle(seen: number): void { if (version === seen) pending = false; }
