import { cookies } from "next/headers";
import Home from "./home-client";

/** The cookie is only a layout HINT (so the right hero/greeting is in the server HTML and nothing jumps); the API still authenticates every request. */
export default async function Page() {
  const hasSession = (await cookies()).has("tg_session");
  return <Home hasSession={hasSession} />;
}
