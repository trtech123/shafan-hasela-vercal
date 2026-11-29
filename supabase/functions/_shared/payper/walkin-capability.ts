/** A cash sale must not be recorded when its documented receipt route is unconfigured. */
export function walkinCashAllowed(actorId: string, read: (name: string) => string | undefined): boolean {
  return read("PAYPER_WALKIN_ENABLED") === "true" &&
    read("PAYPER_WALKIN_CASH_ENABLED") === "true" &&
    Boolean(read("PAYPER_DIRECT_API_KEY")?.trim()) &&
    Boolean(read("PAYPER_DIRECT_API_USER")?.trim()) &&
    (!read("PAYPER_NONCARD_TEST_ACTOR_ID") ||
      read("PAYPER_NONCARD_TEST_ACTOR_ID") === actorId);
}
