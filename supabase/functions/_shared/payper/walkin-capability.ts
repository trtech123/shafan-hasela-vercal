import { pilotCashAllowed } from "./walkin-pilot.ts";

/** A cash sale must not be recorded when its documented receipt route is unconfigured. */
export function walkinCashBroadAllowed(read: (name: string) => string | undefined): boolean {
  return read("PAYPER_WALKIN_CONNECTIVITY_VERIFIED") === "true" &&
    read("PAYPER_WALKIN_ENABLED") === "true" && read("PAYPER_WALKIN_CASH_ENABLED") === "true" &&
    read("PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED") === "true" &&
    read("PAYPER_WALKIN_CASH_GENERAL_ACCESS_ENABLED") === "true" &&
    read("PAYPER_WALKIN_CASH_DIRECT_ENABLED") === "true" &&
    read("PAYPER_WALKIN_CASH_WRAPPER_ENABLED") !== "true" &&
    !!read("PAYPER_DIRECT_API_KEY")?.trim() && !!read("PAYPER_DIRECT_API_USER")?.trim();
}

export function walkinCashRoute(actorId: string, read: (name: string) => string | undefined): "wrapper" | "direct" | null {
  if (read("PAYPER_WALKIN_CONNECTIVITY_VERIFIED") !== "true" ||
    read("PAYPER_WALKIN_ENABLED") !== "true" || read("PAYPER_WALKIN_CASH_ENABLED") !== "true" ||
    !actorId) return null;
  const wrapper = read("PAYPER_WALKIN_CASH_WRAPPER_ENABLED") === "true";
  const direct = read("PAYPER_WALKIN_CASH_DIRECT_ENABLED") === "true";
  if (wrapper === direct || (direct && (!read("PAYPER_DIRECT_API_KEY")?.trim() ||
    !read("PAYPER_DIRECT_API_USER")?.trim()))) return null;
  // A separately enabled post-pilot gate is required for broad cashier access.
  if (walkinCashBroadAllowed(read)) return "direct";
  const pilotActor = read("PAYPER_WALKIN_TEST_ACTOR_ID");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pilotActor ?? "") ||
    pilotActor !== actorId) return null;
  return wrapper ? "wrapper" : "direct";
}

export function walkinCashAllowed(actorId: string, read: (name: string) => string | undefined): boolean {
  return walkinCashRoute(actorId, read) !== null;
}
export function walkinCashCollectionAllowed(actorId: string,
  read: (name: string) => string | undefined): boolean {
  return walkinCashAllowed(actorId, read) &&
    (walkinCashBroadAllowed(read) || pilotCashAllowed(actorId, read));
}

/** Card dispatch has its own pilot and broad-access gates; cash activation cannot open it. */
export function walkinCardAllowed(actorId: string, read: (name: string) => string | undefined): boolean {
  if (read("PAYPER_WALKIN_CONNECTIVITY_VERIFIED") !== "true" ||
    read("PAYPER_WALKIN_ENABLED") !== "true" || read("PAYPER_WALKIN_CARD_ENABLED") !== "true" ||
    !read("PAYPER_DIRECT_API_KEY")?.trim() || !read("PAYPER_DIRECT_API_USER")?.trim()) return false;
  if (read("PAYPER_WALKIN_CUSTOMER_LINK_VERIFIED") === "true" &&
    read("PAYPER_WALKIN_CARD_GENERAL_ACCESS_ENABLED") === "true") return true;
  return read("PAYPER_WALKIN_CARD_PILOT_ENABLED") === "true" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(read("PAYPER_WALKIN_TEST_ACTOR_ID") ?? "") &&
    read("PAYPER_WALKIN_TEST_ACTOR_ID") === actorId;
}
