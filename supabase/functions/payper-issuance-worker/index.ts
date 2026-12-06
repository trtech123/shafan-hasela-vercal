import { createClient } from "npm:@supabase/supabase-js@2.45.0";
import { createPayperIssuanceRuntime } from "../_shared/payper/runtime.ts";
import { createPayperWorkerHandler, runPayperIssuanceBatch } from "../_shared/payper/worker.ts";
import { createPelecardPayperProvider } from "../_shared/payper/provider.ts";
import { lookupVerifiedPayment } from "../_shared/payper/diagnostic.ts";
import { createPayperLedger } from "../_shared/payper/ledger.ts";
import { issueWalkinDocument, dispatchWalkinInvoiceReceipt } from "../_shared/payper/walkin-issuance.ts";

function required(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error("payper_worker_configuration_required");
  return value;
}

// Supervised invocations require a target. Automatic scanning has a separate
// explicit switch and may only read the durable post-verification ledger.
Deno.serve(async (request) => {
  try {
    const secret = required("PAYPER_WORKER_TOKEN");
    const dispatch = async (targetPaymentId: string | null) => {
      if (Deno.env.get("PAYPER_DISPATCH_ENABLED") !== "true")
        return { processed: 0, succeeded: 0, held: 0 };
      const client = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"),
        { auth: { autoRefreshToken: false, persistSession: false } });
      const retired = await client.rpc("retire_canceled_payper_canary");
      if (retired.error) throw new Error("payper_canary_health_unavailable");
      const control = await client.from("payper_dispatch_control")
        .select("enabled,activation_cutoff_utc,future_cutoff_utc,dispatch_remaining,dispatch_mode,canary_payment_id")
        .eq("singleton", true).single();
      if (control.error || !control.data) throw new Error("payper_control_unavailable");
      if (control.data.enabled !== true || !control.data.activation_cutoff_utc
        || !["canary", "continuous"].includes(control.data.dispatch_mode)
        || (control.data.dispatch_mode === "canary" &&
          (!control.data.canary_payment_id || control.data.dispatch_remaining !== 1)))
        return { processed: 0, succeeded: 0, held: 0 };
      if (control.data.dispatch_mode === "canary" && targetPaymentId &&
        targetPaymentId !== control.data.canary_payment_id)
        return { processed: 0, succeeded: 0, held: 0 };
      const constrainedTarget = control.data.dispatch_mode === "canary"
        ? control.data.canary_payment_id : targetPaymentId;
      const { data, error } = await client.rpc("list_payper_dispatch_candidates",
        { p_target_payment_id: constrainedTarget });
      if (error || !Array.isArray(data)) throw new Error("payper_candidates_unavailable");
      const selectedPaymentId = targetPaymentId ?? data[0]?.payment_id;
      if (!selectedPaymentId) return { processed: 0, succeeded: 0, held: 0 };
      const { data: walkin, error: walkinError } = await client.from("pos_walkin_payments")
        .select("customer_system_id").eq("payment_id", selectedPaymentId).maybeSingle();
      if (walkinError) throw new Error("walkin_source_unavailable");
      const { data: physicalWalkin, error: physicalError } = await client.from("physical_walkin_payments")
        .select("customer_system_id").eq("payment_id", selectedPaymentId).maybeSingle();
      if (physicalError || (walkin && physicalWalkin)) throw new Error("walkin_source_unavailable");
      const walkinMarker = physicalWalkin ?? walkin;
      if (walkinMarker) {
        // A marked walk-in payment can never fall through to the legacy
        // Pelecard wrapper, even if this new route is disabled or misconfigured.
        if (Deno.env.get("PAYPER_WALKIN_CONNECTIVITY_VERIFIED") !== "true" ||
          Deno.env.get("PAYPER_WALKIN_ENABLED") !== "true" ||
          (physicalWalkin ? Deno.env.get("PAYPER_PHYSICAL_WALKIN_ENABLED") !== "true" :
            Deno.env.get("PAYPER_WALKIN_CARD_ENABLED") !== "true"))
          return { processed: 0, succeeded: 0, held: 0 };
        const { data: walkinControl, error: controlError } = await client.from("payper_walkin_control")
          .select("enabled,customer_system_id").eq("singleton", true).single();
        if (controlError || !walkinControl?.enabled ||
          walkinControl.customer_system_id !== walkinMarker.customer_system_id)
          return { processed: 0, succeeded: 0, held: 0 };
        if (physicalWalkin) {
          const { data: physicalControl, error: physicalControlError } =
            await client.from("physical_walkin_control").select("enabled,customer_system_id")
              .eq("singleton", true).single();
          if (physicalControlError || !physicalControl?.enabled ||
            physicalControl.customer_system_id !== physicalWalkin.customer_system_id)
            return { processed: 0, succeeded: 0, held: 0 };
        }
        const config = { apiKey: required("PAYPER_DIRECT_API_KEY"),
          apiUser: required("PAYPER_DIRECT_API_USER"),
          customerSystemId: Number(walkinMarker.customer_system_id) };
        const ledger = createPayperLedger(client, true);
        const lookup = createPelecardPayperProvider({ credentials: {
          terminalNumber: required("PELECARD_TERMINAL"), user: required("PELECARD_USER"),
          password: required("PELECARD_PASSWORD"),
        }, dispatchEnabled: false }).lookupTransaction;
        return runPayperIssuanceBatch({
          listCandidates: async () => data.map(row => row.payment_id),
          targetPaymentId: selectedPaymentId,
          holdFailure: ledger.holdFailure,
          issue: id => issueWalkinDocument(id, {
            config, lookup: physicalWalkin
              ? (transactionId: string) => {
                  // The physical provider's authenticated EMV lookup already
                  // established this persisted transaction before finalization.
                  if (!/^[1-9][0-9]{0,19}$/.test(transactionId))
                    throw new Error("physical_walkin_record_unavailable");
                  return Promise.resolve(transactionId);
                } : lookup,
            freeze: async paymentId => {
              const { data: facts, error } = await client.rpc(physicalWalkin
                ? "freeze_physical_walkin_payper_source" : "freeze_walkin_payper_source",
                { p_payment_id: paymentId });
              if (error || !facts) throw new Error("walkin_freeze_source_failed");
              return facts;
            },
            reserve: ledger.reserveDispatch,
            dispatch: (body, options) => dispatchWalkinInvoiceReceipt(body, options),
            record: async (paymentId, outcome) => {
              const { error } = await client.rpc(physicalWalkin
                ? "record_physical_walkin_payper_outcome" : "record_walkin_payper_outcome", {
                p_payment_id: paymentId, p_state: outcome.state,
                p_document_number: outcome.state === "succeeded" ? outcome.documentNumber : null,
                p_document_system_id: outcome.state === "succeeded" ? outcome.documentSystemId : null,
                p_document_url: outcome.state === "succeeded" ? outcome.documentUrl : null,
                p_code: outcome.state === "succeeded" ? null : outcome.safeCode,
              });
              if (error) throw new Error("walkin_record_outcome_failed");
            },
          }),
        });
      }
      const runtime = createPayperIssuanceRuntime({ serviceClient: client, env: {
        PELECARD_TERMINAL: Deno.env.get("PELECARD_TERMINAL"),
        PELECARD_USER: Deno.env.get("PELECARD_USER"),
        PELECARD_PASSWORD: Deno.env.get("PELECARD_PASSWORD"),
        PAYPER_DISPATCH_ENABLED: Deno.env.get("PAYPER_DISPATCH_ENABLED"),
        PAYPER_SEND_BY_MAIL: Deno.env.get("PAYPER_SEND_BY_MAIL"),
      } });
      return runPayperIssuanceBatch({
        listCandidates: async () => data.map(row => row.payment_id),
        targetPaymentId: selectedPaymentId,
        issue: runtime.issue,
        holdFailure: runtime.holdFailure,
      });
    };
    const handler = createPayperWorkerHandler(secret, (targetPaymentId) => dispatch(targetPaymentId), {
      automaticEnabled: Deno.env.get("PAYPER_AUTO_SCAN_ENABLED") === "true",
      runAuto: () => dispatch(null),
    }, {
      // This path is usable only while dispatch is OFF, for credential verification.
      enabled: Deno.env.get("PAYPER_DISPATCH_ENABLED") !== "true",
      runLookup: async (paymentId) => {
        const client = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"),
          { auth: { autoRefreshToken: false, persistSession: false } });
        const provider = createPelecardPayperProvider({ credentials: {
          terminalNumber: required("PELECARD_TERMINAL"), user: required("PELECARD_USER"),
          password: required("PELECARD_PASSWORD"),
        }, dispatchEnabled: false });
        return lookupVerifiedPayment(paymentId, client, provider);
      },
    });
    return handler(request);
  } catch {
    return new Response(JSON.stringify({ error: "worker_unavailable" }),
      { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
});
