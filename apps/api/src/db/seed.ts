import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DishSchema, RestaurantSchema, ALLERGENS } from "@twiggy/core";
import { sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { dishes, restaurants } from "./schema.js";
import { sha256 } from "../lib/ids.js";

const dataDir = process.env.DATA_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../data");

export interface SeedReport { restaurants: number; dishes: number; checksum: string }

/** Strictly validates then idempotently upserts the supplied dataset. IDs are preserved verbatim. */
export async function seed(db: Db, dir = dataDir): Promise<SeedReport> {
  const rawR = readFileSync(path.join(dir, "restaurants.json"), "utf8");
  const rawD = readFileSync(path.join(dir, "dishes.json"), "utf8");
  const R = z.array(RestaurantSchema).parse(JSON.parse(rawR));
  const D = z.array(DishSchema).parse(JSON.parse(rawD));

  const rIds = new Set(R.map((r) => r.id));
  if (rIds.size !== R.length) throw new Error("duplicate restaurant ids");
  if (new Set(D.map((d) => d.id)).size !== D.length) throw new Error("duplicate dish ids");
  for (const d of D) {
    if (!rIds.has(d.restaurant_id)) throw new Error(`dish ${d.id} references unknown restaurant ${d.restaurant_id}`);
    const bad = d.allergens.filter((a) => !(ALLERGENS as readonly string[]).includes(a));
    if (bad.length) throw new Error(`dish ${d.id} has unknown allergen ${bad.join(",")}`);
  }

  await db.transaction(async (tx) => {
    for (let i = 0; i < R.length; i += 100) {
      await tx.insert(restaurants).values(R.slice(i, i + 100).map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description, lat: r.lat, lng: r.lng,
        rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
      }))).onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`, city: sql`excluded.city`, cuisine: sql`excluded.cuisine`, description: sql`excluded.description`,
          lat: sql`excluded.lat`, lng: sql`excluded.lng`, rating: sql`excluded.rating`, openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`, priceBand: sql`excluded.price_band`,
        },
      });
    }
    for (let i = 0; i < D.length; i += 250) {
      await tx.insert(dishes).values(D.slice(i, i + 250).map((d) => ({
        id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level, allergens: d.allergens, pricePaise: d.price * 100, prepMinutes: d.prep_minutes, rating: d.rating,
      }))).onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`, name: sql`excluded.name`, vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`, spiceLevel: sql`excluded.spice_level`, allergens: sql`excluded.allergens`,
          pricePaise: sql`excluded.price_paise`, prepMinutes: sql`excluded.prep_minutes`, rating: sql`excluded.rating`,
        },
      });
    }
  });
  return { restaurants: R.length, dishes: D.length, checksum: sha256(rawR + rawD).slice(0, 16) };
}
