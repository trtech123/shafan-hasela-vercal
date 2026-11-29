import OrderStatusBadge from './OrderStatusBadge';
import PaymentBadge from './PaymentBadge';

// "שולם" is a legacy order status. The financial summary is the authority for
// payment; keep both visible when they disagree so an inconsistency is clear.
export default function OrderStateSummary({ status, financial }) {
  const redundantPaidStatus = status === 'שולם' && financial?.state === 'paid';
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" aria-label="מצב הזמנה ותשלום">
      {!redundantPaidStatus && (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <span className="text-muted-foreground">הזמנה</span>
          <OrderStatusBadge status={status} />
        </span>
      )}
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <span className="text-muted-foreground">תשלום</span>
        <PaymentBadge financial={financial} />
      </span>
    </div>
  );
}
