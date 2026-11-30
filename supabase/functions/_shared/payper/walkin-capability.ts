/** A cash sale must not be recorded when its documented receipt route is unconfigured. */
export function walkinCashRoute(actorId: string, read: (name: string) => string | undefined): "wrapper" | "direct" | null {
  if (read("PAYPER_WALKIN_ENABLED") !== "true" || read("PAYPER_WALKIN_CASH_ENABLED") !== "true" ||
    (read("PAYPER_NONCARD_TEST_ACTOR_ID") && read("PAYPER_NONCARD_TEST_ACTOR_ID") !== actorId)) return null;
  const wrapper = read("PAYPER_WALKIN_CASH_WRAPPER_ENABLED") === "true";
  const direct = read("PAYPER_WALKIN_CASH_DIRECT_ENABLED") === "true";
  if (wrapper === direct || (direct && (!read("PAYPER_DIRECT_API_KEY")?.trim() ||
    !read("PAYPER_DIRECT_API_USER")?.trim()))) return null;
  return wrapper ? "wrapper" : "direct";
}

export function walkinCashAllowed(actorId: string, read: (name: string) => string | undefined): boolean {
  return walkinCashRoute(actorId, read) !== null;
}
