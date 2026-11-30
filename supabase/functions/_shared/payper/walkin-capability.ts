/** A cash sale must not be recorded when its documented receipt route is unconfigured. */
export function walkinCashRoute(actorId: string, read: (name: string) => string | undefined): "wrapper" | "direct" | null {
  const pilotActor = read("PAYPER_WALKIN_TEST_ACTOR_ID");
  if (read("PAYPER_WALKIN_ENABLED") !== "true" || read("PAYPER_WALKIN_CASH_ENABLED") !== "true" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pilotActor ?? "") ||
    pilotActor !== actorId) return null;
  const wrapper = read("PAYPER_WALKIN_CASH_WRAPPER_ENABLED") === "true";
  const direct = read("PAYPER_WALKIN_CASH_DIRECT_ENABLED") === "true";
  if (wrapper === direct || (direct && (!read("PAYPER_DIRECT_API_KEY")?.trim() ||
    !read("PAYPER_DIRECT_API_USER")?.trim()))) return null;
  return wrapper ? "wrapper" : "direct";
}

export function walkinCashAllowed(actorId: string, read: (name: string) => string | undefined): boolean {
  return walkinCashRoute(actorId, read) !== null;
}
