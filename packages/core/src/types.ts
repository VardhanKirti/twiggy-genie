import { z } from "zod";

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export const CitySchema = z.enum(CITIES);
export type City = z.infer<typeof CitySchema>;

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const DietSchema = z.enum(DIETS);
export type Diet = z.infer<typeof DietSchema>;

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Dataset record schemas. Strict: invalid data fails the seed loudly (never silently fixed). */
export const RestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: CitySchema,
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RestaurantRecord = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
export type DishRecord = z.infer<typeof DishSchema>;

/** Runtime shapes the policy engine consumes (money in paise). */
export interface PolicyRestaurant {
  id: string;
  city: string;
  isOpen: boolean;
}
export interface PolicyDish {
  id: string;
  restaurantId: string;
  vegType: string;
  jainFriendly: boolean | null;
  allergens: string[] | null;
  pricePaise: number;
}
export interface Coordinates {
  lat: number;
  lng: number;
}
