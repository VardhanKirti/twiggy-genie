/** All money is integer paise internally. Rupees only at the edges. */
export const rupeesToPaise = (rupees: number): number => {
  if (!Number.isFinite(rupees) || rupees < 0) throw new RangeError(`invalid rupee amount: ${rupees}`);
  return Math.round(rupees * 100);
};
export const paiseToRupees = (paise: number): number => paise / 100;
export const formatINR = (paise: number): string =>
  `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
/** Orders strictly above this need a second explicit acknowledgement (₹2,000). */
export const HIGH_VALUE_THRESHOLD_PAISE = 200_000;
