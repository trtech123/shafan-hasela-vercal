import { createClient } from "npm:@supabase/supabase-js@2.45.0";
import { paymentCorsHeaders, paymentJson, PaymentHttpError } from
  "../pelecard-order-payment/_deployed_shared/payment-http.ts";
import { buildNoncardPayperRequest, dispatchNoncardPayper, noncardCollectionAllowed, type NoncardSource } from
  "../_shared/payper/noncard.ts";
import { buildWalkinInvoiceReceipt, dispatchWalkinInvoiceReceipt } from
  "../_shared/payper/walkin-direct.ts";
import { walkinCardAllowed, walkinCashBroadAllowed, walkinCashCollectionAllowed, walkinCashRoute } from "../_shared/payper/walkin-capability.ts";
import { pilotCashAllowed, pilotCashRequestKey, pilotCashSaleMatches } from
  "../_shared/payper/walkin-pilot.ts";
import { walkinWrapperOutcome } from "../_shared/payper/walkin-wrapper-outcome.ts";
import { checkWalkinCustomer, servicePreflightAllowed } from "../_shared/payper/walkin-preflight.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const required = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error("configuration_required");
  return value;
};

Deno.serve(async request => {
  let cors: HeadersInit = {};
  try {
    cors = paymentCorsHeaders(request, required("PAYMENTS_APP_ORIGINS").split(",").map(x => x.trim()));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") throw new PaymentHttpError(405, "method_not_allowed");
    const token = request.headers.get("Authorization")?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) throw new PaymentHttpError(401, "missing_authorization");
    const raw = await request.text();
    if (raw.length > 16_384) throw new PaymentHttpError(413, "body_too_large");
    const body = JSON.parse(raw) as Record<string, unknown>;
    const serviceRoleKey = required("SUPABASE_SERVICE_ROLE_KEY");
    // The project operator can run this read-only probe without impersonating a cashier.
    // The service key is accepted for this exact action only; all collection actions
    // continue through user authentication and role checks below.
    if (token === serviceRoleKey) {
      if (!servicePreflightAllowed(body, token, serviceRoleKey))
        throw new PaymentHttpError(403, "forbidden");
      const result = await checkWalkinCustomer({ apiKey: Deno.env.get("PAYPER_DIRECT_API_KEY") ?? "",
        apiUser: Deno.env.get("PAYPER_DIRECT_API_USER") ?? "" });
      return paymentJson(result, 200, cors);
    }
    const client = createClient(required("SUPABASE_URL"), serviceRoleKey,
      { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: identity, error: authError } = await client.auth.getUser(token);
    if (authError || !identity.user) throw new PaymentHttpError(401, "invalid_session");
    const { data: profile, error: profileError } = await client.from("profiles")
      .select("role").eq("id", identity.user.id).single();
    const noncardRole = ["admin", "cashier", "קופאי"].includes(String(profile?.role));
    // Other authenticated application roles need the read-only order balance
    // for physical collection; cash and check actions keep their existing roles.
    if (profileError || !profile || (body.action !== "status" && !noncardRole))
      throw new PaymentHttpError(403, "forbidden");
    const actorId = identity.user.id;
    const canCollectWalkinCash = () => walkinCashCollectionAllowed(actorId, name => Deno.env.get(name));
    const canPilotWalkinCash = () => canCollectWalkinCash() &&
      pilotCashAllowed(actorId, name => Deno.env.get(name));
    const canBroadWalkinCash = () => walkinCashBroadAllowed(name => Deno.env.get(name));
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const result = await client.rpc(name, args);
      if (result.error) {
        if (name === 'record_payper_noncard_sale_with_site'
          && result.error.code === '23514'
          && ['accounting_site_invalid', 'accounting_site_mismatch'].includes(result.error.message))
          throw new PaymentHttpError(422, result.error.message);
        throw new PaymentHttpError(409, "collection_review_required");
      }
      return result.data;
    };
    if (body.action === "capabilities")
      return paymentJson({ collectionEnabled: {
        cash: noncardCollectionAllowed("cash", actorId, name => Deno.env.get(name)),
        check: noncardCollectionAllowed("check", actorId, name => Deno.env.get(name)),
      }, walkinCardEnabled: walkinCardAllowed(actorId, name => Deno.env.get(name)),
        walkinCashEnabled: canCollectWalkinCash(),
        walkinCashPilotEnabled: canPilotWalkinCash() }, 200, cors);
    if (body.action === "walkin_provider_preflight") {
      if (profile.role !== "admin" || Object.keys(body).sort().join(",") !== "action")
        throw new PaymentHttpError(403, "forbidden");
      const result = await checkWalkinCustomer({ apiKey: Deno.env.get("PAYPER_DIRECT_API_KEY") ?? "",
        apiUser: Deno.env.get("PAYPER_DIRECT_API_USER") ?? "" });
      return paymentJson(result, 200, cors);
    }
    if (body.action === "status") {
      if (typeof body.orderId !== "string" || !uuid.test(body.orderId))
        throw new PaymentHttpError(400, "order_id_invalid");
      const view = await rpc("get_payper_order_collection", {
        p_actor_id: actorId, p_order_id: body.orderId,
      });
      const billingDefaults = await rpc("get_payper_billing_defaults", {
        p_order_id: body.orderId, p_actor_id: actorId,
      });
      const issues = await rpc("digital_order_payment_issues", {
        p_order_id: body.orderId, p_actor_id: actorId, p_billing: billingDefaults,
      }) as string[];
      const { data: order, error: orderError } = await client.from("orders")
        .select("vat_applicable,customer_snapshot_id").eq("id", body.orderId).single();
      if (orderError || !order) throw new PaymentHttpError(409, "order_collection_review_required");
      return paymentJson({ ...view, billing: billingDefaults,
        billingIssues: [...issues.filter(issue => issue !== "digital_partial_unsupported"),
          ...(order.vat_applicable === false ? ["cash_vat_unsupported"] : [])],
        customerSnapshotId: order.customer_snapshot_id,
        collectionEnabled: {
        cash: noncardCollectionAllowed("cash", actorId, name => Deno.env.get(name)),
        check: noncardCollectionAllowed("check", actorId, name => Deno.env.get(name)),
      } }, 200, cors);
    }
    if (body.action !== "collect" || typeof body.requestKey !== "string" || !uuid.test(body.requestKey))
      throw new PaymentHttpError(400, "request_invalid");
    if (body.method !== "check" && body.method !== "cash")
      throw new PaymentHttpError(400, "method_invalid");
    const walkin = body.billing && typeof body.billing === "object" && !Array.isArray(body.billing)
      && (body.billing as Record<string,unknown>).kind === "walkin";
    if (walkin && (body.method !== "cash" || body.orderId != null ||
      Object.keys(body.billing as Record<string,unknown>).sort().join(",") !== "kind" ||
      body.documentType !== "invoice-receipt" || body.referenceDocumentId != null ||
      !canCollectWalkinCash()))
      throw new PaymentHttpError(503, "walkin_disabled");
    if (walkin && !canBroadWalkinCash()) {
      // The pilot cannot be widened by changing a browser cart or request key.
      const lines = body.lines as Array<Record<string, unknown>> | undefined;
      const productId = Array.isArray(lines) && lines.length === 1 ? lines[0]?.id : null;
      if (typeof productId !== "string" || !uuid.test(productId))
        throw new PaymentHttpError(400, "walkin_pilot_scope_invalid");
      const { data: product, error: productError } = await client.from("products")
        .select("id,name,price,site,status").eq("id", productId).single();
      if (productError || !product || !pilotCashSaleMatches(body, product))
        throw new PaymentHttpError(400, "walkin_pilot_scope_invalid");
      body.requestKey = pilotCashRequestKey();
    }
    if (!walkin && !noncardCollectionAllowed(body.method, actorId, name => Deno.env.get(name)))
      throw new PaymentHttpError(503, "collection_disabled");
    let saved: { paymentId: string; saleId: string; receiptNumber: string; created: boolean;
      orderId?: string; balanceMinor?: number };
    if (typeof body.orderId === "string" && uuid.test(body.orderId)) {
      saved = await rpc("record_payper_order_collection", {
        p_actor_id: actorId, p_request_key: body.requestKey, p_order_id: body.orderId,
        p_method: body.method, p_amount_minor: body.amountMinor,
        p_check: body.method === "check" ? body.check : null,
        p_billing: body.billing, p_document_type: body.documentType,
        p_reference_document_id: body.referenceDocumentId ?? null,
      }) as typeof saved;
    } else if (body.orderId == null) {
      if (body.site !== undefined &&
        !['עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'].includes(String(body.site)))
        throw new PaymentHttpError(400, 'accounting_site_required');
      saved = walkin ? await rpc("record_pos_walkin_cash_sale", {
        p_actor_id: actorId, p_request_key: body.requestKey, p_lines: body.lines,
        p_discount: body.discount ?? null, p_expected_minor: body.amountMinor,
        p_site: body.site,
      }) as typeof saved : await rpc(body.site === undefined
        ? "record_payper_noncard_sale" : "record_payper_noncard_sale_with_site", {
        p_actor_id: actorId, p_request_key: body.requestKey, p_method: body.method,
        p_lines: body.lines,
        p_discount: body.discount ?? null, p_check: body.check,
        p_billing: { ...(body.billing as Record<string, unknown>),
          ...(body.site === undefined ? {} : { site: body.site }) },
        p_document_type: body.documentType, p_reference_document_id: body.referenceDocumentId ?? null,
        p_expected_minor: body.amountMinor,
        ...(body.site === undefined ? {} : { p_site: body.site }),
      }) as typeof saved;
    } else throw new PaymentHttpError(400, "order_id_required");
    if (!uuid.test(saved.paymentId) || !uuid.test(saved.saleId))
      throw new PaymentHttpError(502, "saved_payment_unavailable");
    const { data: ledger, error: ledgerError } = await client.from("payper_document_ledger")
      .select("state,document_number,document_url,reconciliation_code,source_facts")
      .eq("payment_id", saved.paymentId).single();
    if (ledgerError || !ledger) throw new PaymentHttpError(502, "accounting_state_unavailable");
    const view = () => ({ saleId: saved.saleId, paymentId: saved.paymentId,
      receiptNumber: saved.receiptNumber, orderId: saved.orderId ?? null,
      balanceMinor: saved.balanceMinor ?? null, accounting: {
        state: ledger.state, documentNumber: ledger.document_number,
        documentUrl: ledger.document_url, code: ledger.reconciliation_code,
        ...(walkin ? { delivery: "not_requested" } : {}),
      } });
    if (walkin) {
      if (!saved.created || ledger.state !== "source_frozen") return paymentJson(view(), 200, cors);
      if (walkinCashRoute(actorId, name => Deno.env.get(name)) === "wrapper") {
        let request: ReturnType<typeof buildNoncardPayperRequest>;
        try {
          const { data: control, error } = await client.from("payper_walkin_control")
            .select("enabled,customer_system_id").eq("singleton", true).single();
          if (error || !control?.enabled || control.customer_system_id !== 244923 ||
            Number(ledger.source_facts?.customerSystemId) !== 244923)
            throw new Error("walkin_customer_mismatch");
          const facts = ledger.source_facts as Record<string, unknown>;
          request = buildNoncardPayperRequest({
            method: "cash", documentType: "invoice-receipt", referenceDocumentId: null,
            amountMinor: facts.amountMinor, receiptNumber: facts.receiptNumber,
            paidDate: facts.paidDate, items: facts.items, discount: facts.discount,
            vatApplicable: facts.vatApplicable, check: null,
            billing: { kind: "walkin" }, customerSystemId: 244923,
          } as NoncardSource, { terminalNumber: required("PELECARD_TERMINAL"),
            user: required("PELECARD_USER"), password: required("PELECARD_PASSWORD") });
        } catch {
          await rpc("hold_payper_source", { p_payment_id: saved.paymentId });
          ledger.state = "source_blocked";
          ledger.reconciliation_code = "pre_dispatch_review_required";
          return paymentJson(view(), 200, cors);
        }
        await rpc("reserve_check_payper_dispatch", { p_payment_id: saved.paymentId });
        const outcome = await dispatchNoncardPayper(request);
        const accounting = walkinWrapperOutcome(outcome);
        try {
          await rpc("record_check_payper_outcome", {
            p_payment_id: saved.paymentId, p_state: accounting.state,
            p_document_number: accounting.documentNumber,
            p_document_url: accounting.documentUrl,
            p_code: accounting.code,
            p_response_received: outcome.responseReceived === true,
            p_provider_status_code: outcome.providerStatusCode ?? null,
            p_invoice_status: outcome.invoiceStatus ?? null,
            p_invoice_error: outcome.invoiceError ?? null,
          });
        } catch {
          ledger.state = "dispatch_reserved";
          ledger.reconciliation_code = "provider_outcome_unpersisted";
          return paymentJson(view(), 200, cors);
        }
        ledger.state = accounting.state;
        ledger.document_number = accounting.documentNumber;
        ledger.document_url = accounting.documentUrl;
        ledger.reconciliation_code = accounting.code;
        return paymentJson(view(), 200, cors);
      }
      let document;
      try {
        const { data: control, error: controlError } = await client.from("payper_walkin_control")
          .select("enabled,customer_system_id").eq("singleton", true).single();
        if (controlError || !control?.enabled) throw new Error("walkin_control_unavailable");
        const config = { apiKey: required("PAYPER_DIRECT_API_KEY"),
          apiUser: required("PAYPER_DIRECT_API_USER"),
          customerSystemId: Number(control.customer_system_id) };
        if (Number(ledger.source_facts?.customerSystemId) !== Number(control.customer_system_id))
          throw new Error("walkin_customer_mismatch");
        document = { body: buildWalkinInvoiceReceipt(ledger.source_facts, config), config };
      } catch {
        await rpc("hold_payper_source", { p_payment_id: saved.paymentId });
        ledger.state = "source_blocked";
        ledger.reconciliation_code = "pre_dispatch_review_required";
        return paymentJson(view(), 200, cors);
      }
      const reservationId = await rpc("reserve_check_payper_dispatch", { p_payment_id: saved.paymentId });
      const outcome = await dispatchWalkinInvoiceReceipt(document.body,
        { ...document.config, reservationId: String(reservationId), enabled: true });
      try {
        await rpc("record_walkin_payper_outcome", {
          p_payment_id: saved.paymentId, p_state: outcome.state,
          p_document_number: outcome.state === "succeeded" ? outcome.documentNumber : null,
          p_document_system_id: outcome.state === "succeeded" ? outcome.documentSystemId : null,
          p_document_url: outcome.state === "succeeded" ? outcome.documentUrl : null,
          p_code: outcome.state === "succeeded" ? null : outcome.safeCode,
        });
      } catch {
        // The durable one-shot reservation remains; manual reconciliation is mandatory.
        ledger.state = "dispatch_reserved";
        ledger.reconciliation_code = "provider_outcome_unpersisted";
        return paymentJson(view(), 200, cors);
      }
      ledger.state = outcome.state;
      ledger.document_number = outcome.state === "succeeded" ? outcome.documentNumber : null;
      ledger.document_url = outcome.state === "succeeded" ? outcome.documentUrl : null;
      ledger.reconciliation_code = outcome.state === "succeeded" ? null : outcome.safeCode;
      return paymentJson({ ...view(), accounting: { ...view().accounting, delivery: "not_requested" } }, 200, cors);
    }
    const dispatchFlag = body.method === "cash"
      ? "PAYPER_CASH_DISPATCH_ENABLED" : "PAYPER_CHECK_DISPATCH_ENABLED";
    if (!saved.created || ledger.state !== "source_frozen" ||
      Deno.env.get(dispatchFlag) !== "true")
      return paymentJson(view(), 200, cors);
    // Only the creator of a new, frozen obligation may dispatch. An existing
    // request key returns its status and can never send the document again.
    const { data: source, error: sourceError } = await client.from("payper_noncard_payments")
      .select("method,document_type,reference_document_id,check_details,billing,amount_minor")
      .eq("payment_id", saved.paymentId).single();
    const { data: sale, error: saleError } = await client.from("sales")
      .select("items,discount,receipt_number,sale_date")
      .eq("id", saved.saleId).single();
    if (sourceError || saleError || !source || !sale) throw new PaymentHttpError(502, "source_unavailable");
    let payperRequest: ReturnType<typeof buildNoncardPayperRequest>;
    try {
      payperRequest = buildNoncardPayperRequest({
        amountMinor: source.amount_minor, method: source.method,
        documentType: source.document_type, referenceDocumentId: source.reference_document_id,
        receiptNumber: sale.receipt_number, paidDate: sale.sale_date,
        vatApplicable: ledger.source_facts?.vatApplicable,
        items: sale.items, discount: sale.discount,
        billing: source.billing, check: source.check_details,
      } as NoncardSource, { terminalNumber: required("PELECARD_TERMINAL"),
        user: required("PELECARD_USER"), password: required("PELECARD_PASSWORD") });
    } catch {
      await rpc("hold_payper_source", { p_payment_id: saved.paymentId });
      ledger.state = "source_blocked";
      ledger.reconciliation_code = "pre_dispatch_review_required";
      return paymentJson(view(), 200, cors);
    }
    await rpc("reserve_check_payper_dispatch", { p_payment_id: saved.paymentId });
    const outcome = await dispatchNoncardPayper(payperRequest);
    try {
      await rpc("record_check_payper_outcome", {
        p_payment_id: saved.paymentId, p_state: outcome.state,
        p_document_number: outcome.state === "succeeded" ? outcome.documentNumber : null,
        p_document_url: outcome.state === "succeeded" ? outcome.documentUrl : null,
        p_code: outcome.state === "succeeded" ? null : outcome.safeCode ?? "provider_response_uncertain",
        p_response_received: outcome.responseReceived === true,
        p_provider_status_code: outcome.providerStatusCode ?? null,
        p_invoice_status: outcome.invoiceStatus ?? null,
        p_invoice_error: outcome.invoiceError ?? null,
      });
    } catch {
      // The reservation remains durable. Never claim issuance if persistence
      // failed, even when the provider returned a successful response.
      throw new PaymentHttpError(502, "accounting_outcome_unresolved");
    }
    return paymentJson({ ...view(), accounting: outcome.state === "succeeded"
      ? { state: "succeeded", documentNumber: outcome.documentNumber,
        documentUrl: outcome.documentUrl, code: null }
      : { state: "reconciliation_required", documentNumber: null,
        documentUrl: null, code: outcome.safeCode ?? "provider_response_uncertain" } }, 200, cors);
  } catch (error) {
    const status = error instanceof PaymentHttpError ? error.status : 503;
    const code = error instanceof PaymentHttpError ? error.code : "collection_unavailable";
    return paymentJson({ error: { code } }, status, cors);
  }
});
