/** Every machine-readable error code. The type and the OpenAPI enum are both derived from this list, so they cannot drift. */
export const ERROR_CODES = [
  "UNAUTHENTICATED", "VALIDATION_ERROR", "NOT_FOUND", "FORBIDDEN", "CONFLICT", "RATE_LIMITED",
  "RESTAURANT_CLOSED", "CITY_MISMATCH", "ALLERGEN_VIOLATION", "DIET_VIOLATION", "METADATA_INVALID",
  "BUDGET_EXCEEDED", "INVALID_QUANTITY", "MULTI_RESTAURANT_CART", "EMPTY_CART", "DISH_RESTAURANT_MISMATCH",
  "POLICY_VIOLATION", "ETA_EXCEEDED",
  "CONFIRMATION_REQUIRED", "CONFIRMATION_INVALID", "CONFIRMATION_EXPIRED", "CONFIRMATION_STALE",
  "CONFIRMATION_ALREADY_USED", "ACKNOWLEDGEMENT_REQUIRED",
  "GROUP_CONFLICT", "GROUP_CLOSED", "ORDER_NOT_CANCELLABLE", "TIMEOUT", "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Machine-readable, user-safe error. `details` must never contain secrets or other users' data. */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
    public readonly httpStatus = 400,
  ) { super(message); }
  toJSON() { return { code: this.code, message: this.message, details: this.details }; }
}
