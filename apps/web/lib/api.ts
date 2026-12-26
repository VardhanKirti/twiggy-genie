/** Typed client for the commerce API. Identity comes from the httpOnly session cookie only; the CSRF header is required for writes. */
export interface ApiErrorBody { code: string; message: string; details?: Record<string, unknown>; correlation_id?: string }
export class ApiError extends Error {
  constructor(public status: number, public body: ApiErrorBody) { super(body.message); }
  get code() { return this.body.code; }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { Accept: "application/json", ...(init.headers as Record<string, string> | undefined) };
  if (method !== "GET") headers["X-Twiggy-CSRF"] = "1";
  if (init.body !== undefined) headers["Content-Type"] = "application/json"; // a bodyless DELETE labelled as JSON is rejected
  let res: Response;
  try { res = await fetch(path, { ...init, method, headers, credentials: "same-origin" }); }
  catch { throw new ApiError(0, { code: "NETWORK", message: "Can't reach Twiggy Genie. Check your connection and try again." }); }
  const text = await res.text();
  const json = text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null;
  if (!res.ok) {
    const e = (json as { error?: ApiErrorBody } | null)?.error;
    throw new ApiError(res.status, e ?? { code: "HTTP_" + res.status, message: "Something went wrong. Please try again." });
  }
  return json as T;
}

export const api = {
  get: <T,>(p: string) => request<T>(p),
  post: <T,>(p: string, body?: unknown) => request<T>(p, { method: "POST", body: JSON.stringify(body ?? {}) }),
  put: <T,>(p: string, body: unknown) => request<T>(p, { method: "PUT", body: JSON.stringify(body) }),
  patch: <T,>(p: string, body: unknown) => request<T>(p, { method: "PATCH", body: JSON.stringify(body) }),
  del: <T,>(p: string) => request<T>(p, { method: "DELETE" }),
  /** Same operations, policy and audit as the MCP tools. */
  tool: <T,>(name: string, args: Record<string, unknown> = {}) => request<T>(`/api/tools/${name}`, { method: "POST", body: JSON.stringify(args) }),
};

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const DIETS = [
  { id: "veg", label: "Vegetarian", hint: "Vegetarian dishes only" },
  { id: "jain", label: "Jain", hint: "Vegetarian dishes marked Jain-friendly" },
  { id: "eggetarian", label: "Eggetarian", hint: "Vegetarian and egg dishes" },
  { id: "nonveg", label: "Non-vegetarian", hint: "Everything" },
] as const;
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;
export const CUISINES = ["South Indian", "North Indian", "Chinese", "Street Food", "Healthy", "Seafood", "Biryani", "Desserts"] as const;
export const allergenLabel = (a: string) => a.replace("_", " ");

// ---- response shapes (mirror apps/api/src/ops.ts) ----
export interface Profile {
  diet: string; allergens: string[]; allergens_canonical: string[]; unrecognised_allergens: string[];
  city: string; address: string; lat: number; lng: number; default_budget_inr: number | null;
}
export interface Eta { minutes: number; prepMinutes: number; travelMinutes: number; distanceKm: number; simulated: true }
export interface Dish { dish_id: string; name: string; price_inr: number; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean; spice_level: number; allergens: string[]; prep_minutes: number; rating: number; eta_minutes: number | null }
export interface MenuDish extends Dish { orderable: boolean; blocked_by: string[] }
export interface GroupMenu { menu: (MenuDish & { safe_for_group: boolean })[] }
export interface Menu { restaurant: { restaurant_id: string; name: string; cuisine: string; city: string; rating: number; price_band: number; is_open: boolean; open_hours: string }; menu: MenuDish[] }
export interface CatalogRestaurant { restaurant_id: string; name: string; city: string; cuisine: string; rating: number; price_band: number; is_open: boolean; description: string; description_flagged: boolean }
export interface SearchResult {
  order_limits?: { max_total_inr?: number; max_price_inr?: number; max_eta_minutes?: number; exclude_allergens?: string[]; diet?: string };
  city: string; applied_constraints: { diet: string; allergens: string[]; unrecognised_allergens: string[] };
  eligible_dish_count: number; filtered_out: Record<string, number>;
  results: { restaurant_id: string; name: string; cuisine: string; rating: number; price_band: number; is_open: boolean; distance_km: number; dishes: Dish[] }[];
}
export interface CartItem { dish_id: string; name: string; quantity: number; unit_price_inr: number; line_total_inr: number; veg_type: string; rating?: number; spice_level: number; allergens: string[] }
export interface Cart {
  cart_id: string | null; version: number; restaurant: { restaurant_id: string; name: string } | null; items: CartItem[]; total_inr: number;
  eta: Eta | null; issues: { code: string; message: string; dishId?: string }[]; requires_acknowledgement: string[]; delivery_city: string;
  request_budget_inr: number | null; request_limits?: { diet: string | null; exclude_allergens: string[]; max_eta_minutes?: number | null; max_price_inr?: number | null };
}
export interface Pick extends Dish { restaurant: { restaurant_id: string; name: string; cuisine: string }; reasons: string[] }
export interface NowPicks {
  generated_at: string; city: string; period: string; period_label: string; note: string; picks: Pick[];
  weather: { available: false; note: string } | { available: true; mood: string; source: string; temperature_c: number; precipitation_mm: number; raining: boolean; observed_at: string };
}
export type Meal = "breakfast" | "lunch" | "snacks" | "dinner" | "late_night";
export interface MealMenu {
  city: string; period: Meal; period_label: string; weather: NowPicks["weather"]; note: string;
  restaurants: { restaurant_id: string; name: string; cuisine: string; rating: number; dishes: NowPicks["picks"] }[];
}
export interface GroupView {
  group_id: string; status: "open" | "locked" | "checkout" | "placed" | "cancelled" | "expired"; is_host: boolean; restaurant: { restaurant_id: string; name: string; cuisine: string; is_open: boolean };
  city: string; expires_at: string; invite_expires_at: string | null; order_id: string | null; total_inr: number; max_members: number; rule: string;
  members: { user_id?: string; name: string; is_host: boolean; is_you: boolean; subtotal_inr: number; items: { dish_id: string; name: string; quantity: number; unit_price_inr: number; line_total_inr: number; veg_type: string }[] }[];
}
export interface GroupSummary { group_id: string; restaurant: string; status: string; is_host: boolean; member_count: number; created_at: string }
export interface Preview {
  confirmation_id: string; expires_at: string; expires_in_seconds: number; cart_version: number; restaurant: { restaurant_id: string; name: string };
  items: CartItem[]; total_inr: number; eta: Eta | null; delivery: { address: string; city: string };
  safety_receipt: {
    diet: { required: string; pass: boolean }; allergens: { avoiding: string[]; unrecognised: string[]; pass: boolean; note?: string };
    delivery_time?: { max_minutes: number; estimated_minutes: number; pass: boolean };
    restaurant_open: { pass: boolean }; price_verified: { pass: boolean; source: string };
    budget: { per_dish_cap_inr?: number; request_cap_inr: number | null; default_budget_inr: number | null; pass: boolean; default_budget_exceeded: boolean }; disclaimer: string;
  };
  requires_acknowledgement: string[]; simulated: { delivery: boolean; payment: boolean; note: string };
}
export type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
export interface Order {
  order_id: string; status: OrderStatus; restaurant: { restaurant_id: string; name: string }; items: { dish_id: string; name: string; quantity: number; unit_price_inr: number }[];
  total_inr: number; delivery: { address: string; city: string }; placed_at: string; eta_minutes: number; minutes_remaining: number; cancellable: boolean;
  timeline: { seq: number; status: string; at: string }[]; simulated: { delivery: boolean; payment: boolean; note: string };
}
export interface Preferences {
  inference_enabled: boolean; explicit: { favorite_cuisines: string[]; avoid_cuisines: string[]; spice_preference: number | null }; safety_note: string;
  inferred: null | { based_on_orders: number; top_cuisines: { cuisine: string; orders: number }[]; usual_dishes: { dish_id: string; name: string; restaurant: string; restaurant_id: string; times: number; price_inr: number }[]; typical_spice: number | null; average_order_inr: number | null };
}
