export function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Twiggy Genie" focusable="false">
      <rect width="48" height="48" rx="14" fill="#134a2f" />
      <path d="M14 36c6-1 10-6 11-14" stroke="#faf5ea" strokeWidth="3" strokeLinecap="round" fill="none" />
      <path d="M25 22c0-6 4-10 10-10 0 6-3 10-10 10Z" fill="#f2a93b" />
      <path d="M19 30c-5 0-8-3-8-8 5 0 8 3 8 8Z" fill="#7fc79a" />
      <path d="M36 28l1.4 3.2L40.6 32.6 37.4 34 36 37.2 34.6 34 31.4 32.6 34.6 31.2Z" fill="#faf5ea" />
    </svg>
  );
}
export function Wordmark() {
  return (
    <span className="flex items-center gap-2 whitespace-nowrap">
      <LogoMark />
      <span className="font-display text-lg font-bold sm:text-xl leading-none tracking-tight">Twiggy<span className="text-leaf"> Genie</span></span>
    </span>
  );
}
