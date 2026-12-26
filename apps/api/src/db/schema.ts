import {
  boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, bigserial, uniqueIndex,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash"), // null for eval users (token-only)
  isEval: boolean("is_eval").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Browser sessions. Only the SHA-256 of the cookie value is stored. */
export const sessions = pgTable("sessions", {
  idHash: text("id_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** MCP / API bearer tokens. Only the SHA-256 is stored. */
export const apiTokens = pgTable("api_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // 'eval' | 'user' | 'agent' | 'oauth'
  grantId: text("grant_id"), // set for 'oauth' tokens so revoking a connection ends them all
  expiresAt: ts("expires_at").notNull(),
  revokedAt: ts("revoked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Apps that registered themselves to connect over OAuth. Public clients: no secret; `name` is self-declared and untrusted. */
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** One connection attempt: a pending request, then (once a user approves) a single-use code and the tokens issued from it. */
export const oauthGrants = pgTable("oauth_grants", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull().references(() => oauthClients.id, { onDelete: "cascade" }),
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }), // null until the user decides
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  state: text("state"),
  requestHash: text("request_hash").unique(),
  codeHash: text("code_hash").unique(),
  codeUsedAt: ts("code_used_at"),
  revokedAt: ts("revoked_at"),
  expiresAt: ts("expires_at").notNull(), // of the pending request, then of the code
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const oauthRefreshTokens = pgTable("oauth_refresh_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  grantId: text("grant_id").notNull().references(() => oauthGrants.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

export const profiles = pgTable("profiles", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  diet: text("diet").notNull(), // veg | jain | eggetarian | nonveg
  allergens: text("allergens").array().notNull().default([]),
  city: text("city").notNull(),
  addressLine: text("address_line").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  defaultBudgetPaise: integer("default_budget_paise"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  description: text("description").notNull(), // UNTRUSTED. Never sent to an LLM.
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: real("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city_idx").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type").notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  pricePaise: integer("price_paise").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: real("rating").notNull(),
}, (t) => [index("dishes_restaurant_idx").on(t.restaurantId)]);

/** One cart per user. `version` bumps on every mutation; confirmations bind to it. */
export const carts = pgTable("carts", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  version: integer("version").notNull().default(1),
  groupId: text("checkout_group_id"),
  requestSafety: jsonb("request_safety").$type<import("@twiggy/core").RequestConstraints & { search?: Pick<import("@twiggy/core").RequestConstraints, "maxPricePaise" | "maxEtaMinutes" | "extraAllergens" | "diet"> }>().notNull().default({}),
  maxTotalPaise: integer("max_total_paise"), // explicit request budget (hard cap)
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable("cart_items", {
  cartId: text("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.cartId, t.dishId] })]);

/** Confirmation ids: 192-bit random, only the hash stored, single-use, short-lived. */
export const confirmations = pgTable("confirmations", {
  idHash: text("id_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  cartId: text("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
  cartVersion: integer("cart_version").notNull(),
  snapshotHash: text("snapshot_hash").notNull(),
  totalPaise: integer("total_paise").notNull(),
  requiresHighValueAck: boolean("requires_high_value_ack").notNull(),
  requiresBudgetAck: boolean("requires_budget_ack").notNull(),
  /** Set when place_order was first refused for a missing approval. An approval flag only counts after that refusal. */
  ackRefusedAt: ts("ack_refused_at"),
  /** Set only by the signed-in person on the website (never by a tool or a bearer token). */
  humanApprovedAt: ts("human_approved_at"),
  expiresAt: ts("expires_at").notNull(),
  supersededAt: ts("superseded_at"),
  consumedAt: ts("consumed_at"),
  orderId: text("order_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("confirmations_user_idx").on(t.userId)]);

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  status: text("status").notNull(),
  totalPaise: integer("total_paise").notNull(),
  addressLine: text("address_line").notNull(),
  city: text("city").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  travelMinutes: integer("travel_minutes").notNull(),
  idempotencyKey: text("idempotency_key"),
  placedAt: ts("placed_at").notNull(),
  /** Durable simulator schedule: next state change is due at this instant (null = terminal). */
  nextTransitionAt: ts("next_transition_at"),
  cancelledAt: ts("cancelled_at"),
}, (t) => [
  index("orders_user_idx").on(t.userId, t.placedAt),
  index("orders_due_idx").on(t.nextTransitionAt),
  uniqueIndex("orders_idem_uq").on(t.userId, t.idempotencyKey),
]);

export const orderItems = pgTable("order_items", {
  orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull(),
  name: text("name").notNull(),
  unitPricePaise: integer("unit_price_paise").notNull(),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] })]);

/** Append-only lifecycle log; `seq` doubles as the SSE event id. */
export const orderEvents = pgTable("order_events", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  status: text("status").notNull(),
  at: ts("at").notNull(),
}, (t) => [index("order_events_order_idx").on(t.orderId, t.seq)]);

export const auditEvents = pgTable("audit_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: ts("at").notNull().defaultNow(),
  correlationId: text("correlation_id").notNull(),
  userId: text("user_id"),
  channel: text("channel").notNull(), // mcp | web | agent
  action: text("action").notNull(),
  outcome: text("outcome").notNull(), // ok | error
  code: text("code"),
  durationMs: integer("duration_ms"),
  meta: jsonb("meta"),
}, (t) => [index("audit_user_idx").on(t.userId, t.at)]);

/** Genie conversations: state + history are strictly per-user. */
export const conversations = pgTable("conversations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  state: jsonb("state").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("conversations_user_idx").on(t.userId, t.updatedAt)]);

export const messages = pgTable("messages", {
  seq: bigserial("seq", { mode: "number" }).primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  role: text("role").notNull(), // user | assistant
  text: text("text").notNull(),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("messages_conv_idx").on(t.conversationId, t.seq)]);

/** One row per Genie turn: routing, tool trace, token usage, latency. Feeds the eval dashboard. */
export const agentTurns = pgTable("agent_turns", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  route: text("route"),
  trace: jsonb("trace").notNull(),
  usage: jsonb("usage").notNull(),
  latencyMs: integer("latency_ms"),
  firstTokenMs: integer("first_token_ms"),
  error: text("error"),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("agent_turns_conv_idx").on(t.conversationId, t.at)]);

/** Explicit, user-controlled ordering preferences. NEVER consulted by the safety policy (diet/allergens live in `profiles`). */
export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  inferenceEnabled: boolean("inference_enabled").notNull().default(true),
  favoriteCuisines: text("favorite_cuisines").array().notNull().default([]),
  avoidCuisines: text("avoid_cuisines").array().notNull().default([]),
  spicePreference: integer("spice_preference"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Group ordering (bonus). Shared-meal rule: every dish must be safe for EVERY member. Only the host can check out. */
export const groupOrders = pgTable("group_orders", {
  id: text("id").primaryKey(),
  hostUserId: text("host_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  city: text("city").notNull(),
  tokenHash: text("token_hash").notNull().unique(), // the join token itself is never stored
  status: text("status").notNull().default("open"), // open | locked | checkout | placed | cancelled
  orderId: text("order_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  inviteExpiresAt: ts("invite_expires_at"), // the shared link: friends can join and add only until this time (null on groups created before it existed)
}, (t) => [index("group_orders_host_idx").on(t.hostUserId)]);

export const groupMembers = pgTable("group_members", {
  groupId: text("group_id").notNull().references(() => groupOrders.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  joinedAt: ts("joined_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("group_members_user_idx").on(t.userId)]);

export const groupItems = pgTable("group_items", {
  groupId: text("group_id").notNull().references(() => groupOrders.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.groupId, t.userId, t.dishId] })]);

export const schema = {
  users, sessions, apiTokens, profiles, restaurants, dishes, carts, cartItems,
  confirmations, orders, orderItems, orderEvents, auditEvents, conversations, messages, agentTurns, userPreferences, groupOrders, groupMembers, groupItems,
};
