import type { Coordinates } from "./types.js";

/** Documented, configurable assumptions. ETAs are SIMULATED estimates. */
export interface EtaConfig {
  speedKmph: number;       // average rider speed
  roadFactor: number;      // crow-flies → road distance multiplier
  extraItemMinutes: number; // kitchen overhead per additional distinct item
}
export const DEFAULT_ETA_CONFIG: EtaConfig = { speedKmph: 25, roadFactor: 1.3, extraItemMinutes: 2 };

const EARTH_RADIUS_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: Coordinates, b: Coordinates): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface Eta {
  minutes: number;
  prepMinutes: number;
  travelMinutes: number;
  distanceKm: number;
  simulated: true;
}

/**
 * ETA = prep + travel. prep = max(item prep) + extraItemMinutes × (distinct items − 1).
 * Returns null (never a guess) if any required input is missing/invalid.
 */
export function estimateEta(
  prepMinutesPerItem: readonly number[],
  from: Coordinates | null | undefined,
  to: Coordinates | null | undefined,
  cfg: EtaConfig = DEFAULT_ETA_CONFIG,
): Eta | null {
  if (!from || !to || prepMinutesPerItem.length === 0) return null;
  if (![from.lat, from.lng, to.lat, to.lng].every(Number.isFinite)) return null;
  if (!prepMinutesPerItem.every((p) => Number.isFinite(p) && p > 0)) return null;
  const distanceKm = haversineKm(from, to) * cfg.roadFactor;
  const travel = (distanceKm / cfg.speedKmph) * 60;
  const prep = Math.max(...prepMinutesPerItem) + cfg.extraItemMinutes * (prepMinutesPerItem.length - 1);
  return {
    minutes: Math.ceil(prep + travel),
    prepMinutes: prep,
    travelMinutes: Math.ceil(travel),
    distanceKm: Math.round(distanceKm * 10) / 10,
    simulated: true,
  };
}

/** Deterministic evaluation-user delivery origin per city (centroid of that city's 20 restaurants). */
export const CITY_CENTROIDS: Record<string, Coordinates> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
  Pune: { lat: 18.51159, lng: 73.87447 },
};
