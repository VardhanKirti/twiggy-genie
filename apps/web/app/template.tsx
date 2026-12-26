import type { ReactNode } from "react";

/** Remounts on every route change, which replays the CSS entrance in globals.css. */
export default function Template({ children }: { children: ReactNode }) {
  return <div className="page-enter">{children}</div>;
}
