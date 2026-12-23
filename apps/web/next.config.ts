import type { NextConfig } from "next";

/** The browser only ever talks to this origin; /api/* is proxied to the Fastify commerce API so
 *  the session cookie is first-party (SameSite=Lax) and the API's CSRF/origin checks see our origin. */
const API_ORIGIN = process.env.API_ORIGIN ?? "http://127.0.0.1:3001";

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Compression stays ON for text assets. Live order updates are guarded by an e2e test that requires the SSE stream to deliver
  // status changes faster than the 15 s polling fallback, so a buffering proxy would fail CI.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_ORIGIN}/api/:path*` }];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
      ],
    }];
  },
};
export default config;
