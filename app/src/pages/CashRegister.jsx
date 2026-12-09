import { useState, useEffect, useRef } from "react";
import { supabase } from "@/api/supabaseClient";
import { toast } from "sonner";
import { useLocation, useNavigate } from "react-router-dom";
import ActivityGrid from "@/components/cashregister/ActivityGrid";
import ProductGrid from "@/components/cashregister/ProductGrid";
import Cart from "@/components/cashregister/Cart";
import PaymentScreen from "@/components/cashregister/PaymentScreen";
import ReceiptScreen from "@/components/cashregister/ReceiptScreen";
import OrderCollection from "@/components/cashregister/OrderCollection";
import { calculateCheckoutTotals } from "@/payments/pelecardPayments";
import { posPendingKeyForActor, startPosCheckout, posPaymentErrorMessage } from '@/payments/posPayments';
import { standaloneCheckoutRequestKey, standalonePendingKeyForActor } from '@/payments/standaloneCheckout';
import { validOrderId } from '@/payments/orderPayments';
import { getPhysicalAvailability, requestPhysicalPayment, startDirectPhysical, startHostedPhysical } from '@/payments/physical/client';
import { buildStandaloneCheckout } from "@/payments/standaloneCart";
import { verifiedStandaloneSite } from "@/payments/standaloneSite";
import { useAuth } from "@/lib/AuthContext";
import { BRAND } from "@/lib/orderDocText";
import { filterProducts } from "@/lib/productCatalog";
import { requireAccountingSite } from '@/payments/accountingSite';

function CategorySelector({ label, categories, selected, onSelect }) {
  return <nav aria-label={label} dir="rtl" className="mb-4 flex max-w-full gap-2 overflow-x-auto pb-2">
    {['all', ...categories].map(category => <button key={category} type="button"
      aria-pressed={selected === category} onClick={() => onSelect(category)}
      className={`shrink-0 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium ${selected === category
        ? 'border-primary bg-primary text-white' : 'border-slate-300 bg-white text-slate-700'}`}>
      {category === 'all' ? 'הכול' : category}
    </button>)}
  </nav>;
}

// SCREENS: menu | payment | receipt
export default function CashRegister() {
  const location = useLocation();
  const collectionOrderId = new URLSearchParams(location.search).get('orderId');
  const navigate = useNavigate();
  const { user } = useAuth();
  const canPayOrder = ['admin', 'cashier', 'קופאי'].includes(user?.role) && validOrderId(user?.id);
  const canPayPhysical = ['admin', 'cashier', 'קופאי'].includes(user?.role) && validOrderId(user?.id);
  const canUseLegacyManualSale = ['admin', 'cashier', 'קופאי'].includes(user?.role);
  const [activities, setActivities] = useState([]);
  const [products, setProducts] = useState([]);
  const [catalogTab, setCatalogTab] = useState('service');
  const [productCategory, setProductCategory] = useState('all');
  const [activityCategory, setActivityCategory] = useState('all');
  const [productSearch, setProductSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [cartItems, setCartItems] = useState([]);
  const [accountingSite, setAccountingSite] = useState('');
  const [screen, setScreen] = useState("menu");
  const [receiptData, setReceiptData] = useState(null);
  // null = no discount; else { type, mode: 'percentage'|'fixed', value }
  const [discount, setDiscount] = useState(null);
  // null = standalone sale; else { id, order_number, client_name, client_phone, organization }
  const [linkedOrder, setLinkedOrder] = useState(null);
  const posCheckoutId = useRef(null);
  const digitalInFlight = useRef(false);
  const [digitalBusy, setDigitalBusy] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const physicalCheckoutId = useRef(null);
  const [physicalBusy, setPhysicalBusy] = useState(false);
  const [physicalAvailability, setPhysicalAvailability] = useState(null);
  const [physicalDevices, setPhysicalDevices] = useState([]);
  const [physicalWorkstation, setPhysicalWorkstation] = useState(() =>
    localStorage.getItem('pelecard.physicalWorkstation.v1') || '');
  const manualSaleSubmitted = useRef(false);
  const checkRequestKey = useRef(null);
  const [manualSaleSaving, setManualSaleSaving] = useState(false);
  const [noncardEnabled, setNoncardEnabled] = useState({ cash: false, check: false });
  const [walkinCashEnabled, setWalkinCashEnabled] = useState(false);
  const [walkinCardEnabled, setWalkinCardEnabled] = useState(false);
  const physicalFlag = import.meta.env.VITE_PELECARD_PHYSICAL_ENABLED === 'true';
  const standalonePhysicalGate = import.meta.env.VITE_STANDALONE_CT20_ENABLED === 'true';
  const physicalRoute = import.meta.env.VITE_PELECARD_PHYSICAL_DIRECT_ENABLED === 'true' ? 'direct' : 'hosted';
  const physicalAllowed = physicalAvailability?.visible === true && physicalAvailability.route === physicalRoute;
  const physicalReady = physicalAllowed && physicalAvailability.ready === true;
  const physicalWalkinReady = physicalReady && physicalRoute === 'direct' &&
    import.meta.env.VITE_PELECARD_PHYSICAL_WALKIN_ENABLED === 'true' &&
    physicalAvailability.walkinReady === true;

  useEffect(() => {
    if (collectionOrderId || screen !== 'payment' || !canPayPhysical ||
      !physicalFlag || !standalonePhysicalGate) return;
    let active = true;
    getPhysicalAvailability(supabase).then(value => { if (active) setPhysicalAvailability(value); })
      .catch(() => { if (active) setPhysicalAvailability(null); });
    return () => { active = false; };
  }, [collectionOrderId, screen, canPayPhysical, physicalFlag, standalonePhysicalGate]);

  useEffect(() => {
    if (collectionOrderId || screen !== 'payment' || !physicalReady) return;
    let active = true;
    requestPhysicalPayment(supabase, { action: 'devices' }).then(devices => {
      if (!active) return;
      setPhysicalDevices(devices);
      setPhysicalWorkstation(current => devices.some(device => device.workstationCode === current)
        ? current : devices.length === 1 ? devices[0].workstationCode : '');
    }).catch(() => { if (active) setPhysicalDevices([]); });
    return () => { active = false; };
  }, [collectionOrderId, screen, physicalReady]);

  useEffect(() => {
    if (collectionOrderId || screen !== 'payment' || !canPayOrder || !supabase.functions?.invoke) return;
    let active = true;
    supabase.functions.invoke('payper-noncard-collection', { body: { action: 'capabilities' } })
      .then(({ data, error }) => {
        if (active && !error) {
          const identifiedCash = data?.collectionEnabled?.cash === true;
          const walkinCash = (import.meta.env.VITE_POS_WALKIN_CUSTOMER_LINK_VERIFIED === 'true' ||
            (import.meta.env.VITE_POS_WALKIN_CASH_PILOT_ENABLED === 'true' &&
              data?.walkinCashPilotEnabled === true)) &&
            import.meta.env.VITE_POS_WALKIN_CASH_ENABLED === 'true' &&
            data?.walkinCashEnabled === true;
          setWalkinCashEnabled(walkinCash);
          setWalkinCardEnabled(import.meta.env.VITE_POS_WALKIN_CARD_ENABLED === 'true' &&
            data?.walkinCardEnabled === true);
          setNoncardEnabled({ cash: identifiedCash || walkinCash,
            identifiedCash, check: data?.collectionEnabled?.check === true });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [collectionOrderId, screen, canPayOrder]);

  useEffect(() => {
    if (collectionOrderId) return;
    const load = async () => {
      const { data, error } = await supabase
        .from('activities')
        .select('*')
        .eq('status', 'פעיל');
      if (error) {
        console.error('activities fetch error:', error);
        toast.error('שגיאה בטעינת הפעילויות');
      }
      setActivities(data ?? []);
      const {data:productRows,error:productError}=await supabase.from('products').select('id,name,price,site,image_url,status,cafeteria_category').eq('status','פעיל');
      if(productError)toast.error('שגיאה בטעינת המוצרים');
      setProducts(productRows??[]);

      // Load prefilled item from URL (coming from Schedule)
      const params = new URLSearchParams(location.search);
      const prefill = params.get("prefill");
      if (prefill) {
        const item = JSON.parse(prefill);
        setCartItems([{ ...item, kind:'service', qty: item.qty || 1, customPrice: item.customPrice || 0,
          catalogPrice: data?.find(row=>row.id===item.id)?.price_per_person ?? null }]);
        setScreen("payment");
      }

      setLoading(false);
    };
    load();
  }, [collectionOrderId]);

  const addToCart = (activity) => {
    setCartItems(prev => {
      const existing = prev.find(i => i.id === activity.id);
      if (existing) return prev.map(i => i.id === activity.id ? { ...i, qty: i.qty + 1 } : i);
      return [...prev, { ...activity, kind:'service', catalogPrice:activity.price_per_person,
        qty: 1, customPrice: activity.price_per_person || 0 }];
    });
  };

  const addProduct=(product)=>setCartItems(prev=>{
    const existing=prev.find(item=>item.id===product.id);
    if(existing)return prev.map(item=>item.id===product.id?{...item,qty:item.qty+1}:item);
    return [...prev,{...product,kind:'product',catalogPrice:product.price,qty:1,customPrice:product.price||0}];
  });

  const updateQty = (id, delta) => {
    setCartItems(prev =>
      prev.map(i => i.id === id ? { ...i, qty: Math.max(1, i.qty + delta) } : i)
    );
  };

  const updatePrice = (id, price) => {
    setCartItems(prev => prev.map(i => i.id === id ? { ...i, customPrice: Number(price) } : i));
  };

  const removeItem = (id) => setCartItems(prev => prev.filter(i => i.id !== id));

  // Use the same integer-agorot arithmetic as server-side initiation.
  // Selecting a discount type alone does not apply a discount. Never send a
  // zero-value discount: the server correctly rejects it as discount_invalid.
  const discountUnset = discount && (discount.value == null ||
    (typeof discount.value === 'string' && discount.value.trim() === '') ||
    Number(discount.value) === 0);
  const appliedDiscount = discountUnset ? null : discount;
  const checkoutTotals = calculateCheckoutTotals(cartItems, appliedDiscount);
  const { subtotal, discountAmount, total } = checkoutTotals;
  const discountValid = checkoutTotals.valid;
  const standaloneSite = verifiedStandaloneSite(cartItems);
  const standalonePhysicalDevices = physicalDevices.filter(device => device.accountingSite);
  const standaloneDevice = standalonePhysicalDevices.find(device =>
    device.workstationCode === physicalWorkstation) ??
    (standalonePhysicalDevices.length === 1 ? standalonePhysicalDevices[0] : null);
  useEffect(() => {
    if (screen === 'payment' && !collectionOrderId && !accountingSite && standaloneSite) {
      setAccountingSite(standaloneSite);
    }
  }, [screen, collectionOrderId, accountingSite, standaloneSite]);
  let hostedPreview=null;
  try{
    hostedPreview=buildStandaloneCheckout(cartItems.map(item=>({kind:item.kind,id:item.id,qty:item.qty})),
      cartItems.map(item=>({kind:item.kind,id:item.id,name:item.name,price:Number(item.catalogPrice),status:'פעיל'})));
  }catch{/* The server makes the final eligibility decision. */}
  const canUseCatalogCart=discountValid&&(!appliedDiscount||user?.role==='admin')&&
    hostedPreview&&cartItems.every((item,index)=>Number(item.customPrice)===hostedPreview.items[index].customPrice);
  const canHostedCart=Boolean(standaloneSite)&&accountingSite===standaloneSite&&canUseCatalogCart;
  const productCategories = [...new Set(products.map(item => item.cafeteria_category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'he'));
  const activityCategories = [...new Set(activities.map(item => item.category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'he'));
  const visibleProducts = filterProducts(products, { cafeteria: null, category: productCategory, search: productSearch });
  const visibleActivities = activityCategory === 'all' ? activities
    : activities.filter(item => item.category === activityCategory);

  const checkoutKeyForCart = cart => {
    const actorId = user?.id;
    const sharedKey = standalonePendingKeyForActor(actorId);
    const requestKey = standaloneCheckoutRequestKey(actorId, cart,
      sharedKey ? sessionStorage.getItem(sharedKey) : null,
      sessionStorage.getItem(posPendingKeyForActor(actorId)));
    if (!requestKey) throw new Error('standalone_checkout_identity_unavailable');
    sessionStorage.setItem(sharedKey, JSON.stringify({ actorId, cart: JSON.stringify(cart), requestKey }));
    return requestKey;
  };

  const handlePaymentConfirm = async (method, paymentDetails = null) => {
    if (method !== "מזומן" && method !== "צ'ק") {
      toast.error('מסלול זה חסום עד לאימות תקבול ומסמך Payper. לא נרשמה מכירה.');
      return;
    }
    if (!canUseLegacyManualSale) {
      toast.error('אמצעי תשלום זה אינו זמין לתפקיד זה');
      return;
    }
    if (!standaloneSite && !linkedOrder?.id) {
      toast.error('לסל זה אין מתחם מאומת בקטלוג. אין לקבל תשלום לפני תיקון שיוך הפריטים.');
      return;
    }
    if (manualSaleSubmitted.current) {
      toast.error('מצב התשלום הקודם דורש בדיקה לפני ניסיון נוסף.');
      return;
    }
    if (!linkedOrder?.id) {
      try { requireAccountingSite(accountingSite); }
      catch { toast.error('בחרו אתר מכירה לפני תחילת התשלום'); return; }
      if (accountingSite !== standaloneSite) {
        toast.error('אתר המכירה אינו תואם לאתר הפריט. תקנו את הסל לפני ניסיון תשלום.');
        return;
      }
    }
    manualSaleSubmitted.current = true;
    setManualSaleSaving(true);
    if (linkedOrder?.id) {
      manualSaleSubmitted.current = false;
      setManualSaleSaving(false);
      navigate(`/cashregister?orderId=${encodeURIComponent(linkedOrder.id)}`);
      return;
    }

    if (!(method === "צ'ק" ? noncardEnabled.check : noncardEnabled.cash)) {
      toast.error('אמצעי התשלום הזה עדיין לא הופעל לקופה זו. בחרו אמצעי תשלום זמין.');
      manualSaleSubmitted.current = false;
      setManualSaleSaving(false);
      return;
    }
    const cart = { lines: cartItems.map(item => ({ kind: item.kind,
      id: item.id, qty: item.qty })),
      discount: appliedDiscount ? { type: appliedDiscount.type, mode: appliedDiscount.mode,
        value: Number(appliedDiscount.value) } : null };
    checkRequestKey.current = checkoutKeyForCart(cart);
    const { billing, document_type: documentType, reference_document_id: referenceDocumentId,
      ...check } = paymentDetails || {};
    const isCheck = method === "צ'ק";
    try {
      const { data, error } = await supabase.functions.invoke('payper-noncard-collection', { body: {
        action: 'collect', requestKey: checkRequestKey.current, method: isCheck ? 'check' : 'cash',
        site: accountingSite,
        amountMinor: Math.round(total * 100), check: isCheck ? check : null, billing, documentType,
        referenceDocumentId, lines: cart.lines,
        discount: cart.discount,
      } });
      if (error) throw error;
      if (data?.error || !data?.receiptNumber) throw new Error('check_collection_unresolved');
      setReceiptData({ items: cartItems, total, method, paymentDetails: isCheck ? check : null,
        discount: appliedDiscount ? { type: appliedDiscount.type, amount: discountAmount,
          original_total: subtotal } : null,
        linkedOrder: null, timestamp: new Date(), receiptNumber: data.receiptNumber,
        accounting: data.accounting });
      setScreen('receipt');
    } catch (failure) {
      let code = null;
      try { code = (await failure?.context?.json())?.error?.code; } catch { /* Unknown outcome stays blocked. */ }
      if (code === 'accounting_site_invalid' || code === 'accounting_site_mismatch') {
        toast.error('אתר המכירה אינו תואם לאתר הפריט. תקנו את הסל לפני ניסיון תשלום.');
      } else {
        toast.error('תוצאת שמירת התשלום אינה ודאית. יש לבדוק את דוח המכירות והנהלת החשבונות לפני ניסיון נוסף.');
      }
    } finally { setManualSaleSaving(false); }
  };

  const handlePelecardStart = async billing => {
    if (!canPayOrder || digitalInFlight.current) return;
    if (billing?.kind === 'walkin' && !walkinCardEnabled) {
      toast.error('אשראי ללקוח כללי טרם אומת. בחרו לקוח מזוהה או תשלום מזומן זמין.');
      return;
    }
    if (linkedOrder?.id) { navigate(`/cashregister?orderId=${encodeURIComponent(linkedOrder.id)}`); return; }
    if (!accountingSite) { toast.error('בחרו אתר מכירה לפני תחילת התשלום'); return; }
    if (!canHostedCart) return;
    setPaymentError('');
    digitalInFlight.current = true; setDigitalBusy(true);
    const cart = {
      site: requireAccountingSite(accountingSite),
      lines: cartItems.map(item => ({ kind: item.kind, id: item.id, qty: item.qty })),
      discount: appliedDiscount ? { type: appliedDiscount.type, mode: appliedDiscount.mode, value: Number(appliedDiscount.value) } : null,
    };
    const actorId = user.id;
    const cartIdentity = JSON.stringify(cart);
    const pendingKey = posPendingKeyForActor(actorId);
    if (posCheckoutId.current?.actorId !== actorId || posCheckoutId.current?.cart !== cartIdentity)
      posCheckoutId.current = { actorId, cart: cartIdentity,
        requestKey: checkoutKeyForCart(cart) };
    const requestKey = posCheckoutId.current.requestKey;
    sessionStorage.setItem(pendingKey, JSON.stringify({ requestKey, cart: cartIdentity, actorId }));
    try {
      const result = await startPosCheckout(supabase, { requestKey, cart, billing });
      // A usable hosted URL redirects inside startPosCheckout. Otherwise the
      // existing route is only a read-only result or recovery screen.
      if (!result.canResume || !result.redirectUrl) navigate('/payment/pos', { state: { checkoutId: requestKey, cart } });
    } catch (reason) {
      const safe = ['capability_disabled', 'walkin_disabled', 'catalog_item_unavailable', 'cart_invalid',
        'cart_line_invalid', 'cart_amount_invalid', 'discount_invalid', 'pos_payment_forbidden',
        'request_key_conflict', 'pos_payment_in_progress',
        'billing_identity_required',
        'billing_email_required', 'accounting_site_invalid',
        'accounting_site_mismatch'].includes(reason?.code);
      if (safe) {
        const message = posPaymentErrorMessage(reason.code);
        setPaymentError(message);
        toast.error(message);
        digitalInFlight.current = false; setDigitalBusy(false);
      } else {
        const message = 'מצב התשלום אינו ודאי. בדקו את הניסיון הקיים לפני פעולה נוספת.';
        setPaymentError(message);
        toast.error(message);
        navigate('/payment/pos', { state: { checkoutId: requestKey, cart } });
      }
    }
  };

  const handlePhysicalStart = async billing => {
    if (billing?.kind === 'walkin' && !physicalWalkinReady) return;
    if (!standalonePhysicalGate || !physicalReady ||
      import.meta.env.VITE_PELECARD_PHYSICAL_ENABLED !== 'true' ||
      !canPayPhysical || linkedOrder?.id || !canUseCatalogCart || !standaloneDevice) return;
    const cart = {
      site: requireAccountingSite(standaloneDevice.accountingSite),
      lines: cartItems.map(item => ({ kind: item.kind, id: item.id, qty: item.qty })),
      discount: appliedDiscount ? { type: appliedDiscount.type, mode: appliedDiscount.mode, value: Number(appliedDiscount.value) } : null,
    };
    // One cart keeps its request key across station changes and payment-method
    // retries. A previously reserved request cannot move to another terminal.
    physicalCheckoutId.current = checkoutKeyForCart({ ...cart, site: standaloneSite || null });
    const requestKey = physicalCheckoutId.current;
    const direct = import.meta.env.VITE_PELECARD_PHYSICAL_DIRECT_ENABLED === 'true';
    localStorage.setItem('pelecard.physicalPending.v1', JSON.stringify({ requestKey,
      orderId: null, cart: JSON.stringify(cart), mode: direct ? 'direct' : 'hosted' }));
    setPhysicalBusy(true);
    try {
      const result = await (direct ? startDirectPhysical : startHostedPhysical)(supabase, { requestKey, cart, billing,
        workstationCode: standaloneDevice.workstationCode });
      if (direct || result.state !== 'pending' || !result.redirectUrl)
        navigate('/payment/physical', { state: { checkoutId: requestKey, cart } });
    } catch (reason) {
      if (['physical_register_004_unavailable', 'physical_register_unavailable'].includes(reason?.message)) {
        localStorage.removeItem('pelecard.physicalPending.v1');
        physicalCheckoutId.current = null;
        toast.error('לא נמצא מסופון CT20 משויך לקופה. בדקו את הגדרות המסופון.');
      } else {
        toast.error('מצב התשלום הפיזי אינו ודאי. בדקו את הניסיון הקיים לפני פעולה נוספת.');
        navigate('/payment/physical', { state: { checkoutId: requestKey, cart } });
      }
    } finally { setPhysicalBusy(false); }
  };

  const handleNewSale = () => {
    const sharedKey = standalonePendingKeyForActor(user?.id);
    if (sharedKey) sessionStorage.removeItem(sharedKey);
    const hostedKey = posPendingKeyForActor(user?.id);
    if (hostedKey) sessionStorage.removeItem(hostedKey);
    manualSaleSubmitted.current = false;
    checkRequestKey.current = null;
    posCheckoutId.current = null;
    digitalInFlight.current = false;
    setDigitalBusy(false);
    setPaymentError('');
    physicalCheckoutId.current = null;
    setPhysicalBusy(false);
    setCartItems([]);
    setAccountingSite('');
    setScreen("menu");
    setReceiptData(null);
    setDiscount(null);
    setLinkedOrder(null);
  };

  if (collectionOrderId) return <OrderCollection orderId={collectionOrderId} />;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-slate-900">
        <div className="w-10 h-10 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
      </div>
    );
  }

  if (screen === "receipt") {
    return <ReceiptScreen receipt={receiptData} onNewSale={handleNewSale} />;
  }

  if (screen === "payment") {
    return (
      <PaymentScreen
        total={total}
        cartItems={cartItems}
        accountingSite={accountingSite}
        catalogSite={standaloneSite}
        onAccountingSiteChange={setAccountingSite}
        onConfirm={handlePaymentConfirm}
        manualSaleSaving={manualSaleSaving}
        manualMethodsEnabled={canUseLegacyManualSale}
        noncardEnabled={{ ...noncardEnabled,
          cash: noncardEnabled.cash && accountingSite === standaloneSite && Boolean(standaloneSite),
          check: noncardEnabled.check && accountingSite === standaloneSite && Boolean(standaloneSite) }}
        walkinCashEnabled={walkinCashEnabled && !linkedOrder?.id}
        walkinCardEnabled={walkinCardEnabled && !linkedOrder?.id}
        physicalWalkinEnabled={physicalWalkinReady && standalonePhysicalDevices.length > 0 && !linkedOrder?.id}
        onPelecard={handlePelecardStart}
        pelecardBusy={digitalBusy}
        paymentError={paymentError || (!standaloneSite
          ? 'הסל כולל פריטים מאתרים שונים או ללא אתר בקטלוג. במסופון פיזי אתר המכירה נקבע לפי העמדה.' : '')}
        onPhysicalTerminal={handlePhysicalStart}
        physicalTerminalBusy={physicalBusy}
        physicalDevices={standalonePhysicalDevices}
        physicalWorkstation={standaloneDevice?.workstationCode ?? ''}
        onPhysicalWorkstationChange={value => {
          setPhysicalWorkstation(value);
          if (value) localStorage.setItem('pelecard.physicalWorkstation.v1', value);
          else localStorage.removeItem('pelecard.physicalWorkstation.v1');
        }}
        physicalTerminalVisible={Boolean(standalonePhysicalGate && physicalFlag && physicalAllowed)}
        physicalTerminalSelectable={Boolean(standalonePhysicalGate && physicalFlag && physicalAllowed &&
          canPayPhysical && canUseCatalogCart && !linkedOrder?.id && !physicalBusy)}
        physicalTerminalEnabled={Boolean(standalonePhysicalGate && physicalFlag && physicalReady &&
          standalonePhysicalDevices.length > 0 && canPayPhysical && canUseCatalogCart && !linkedOrder?.id && !physicalBusy)}
        pelecardEnabled={canPayOrder && (Boolean(linkedOrder?.id)||canHostedCart)}
        pelecardHint={linkedOrder?.id?'מעבר לתשלום ההזמנה השמורה; הסכום לפי ההזמנה':
          canHostedCart?`מתחם ${standaloneSite}; מחירי הקטלוג והסכום יאומתו בשרת לפני מעבר לפלאקארד`:
          standaloneSite && !accountingSite?'בחרו אתר מכירה תואם למוצרי הסל כדי להפעיל תשלום באשראי':
          standaloneSite && accountingSite !== standaloneSite?`מוצרי הסל משויכים ל${standaloneSite}, אך אתר המכירה שנבחר הוא ${accountingSite}. בחרו אתר תואם או החליפו מוצר.`:
          'תשלום פלאקארד דורש מחיר קטלוג קבוע וללא שינוי ידני; הנחה מחייבת מנהל'}
        onBack={() => { setPaymentError(''); setScreen("menu"); }}
      />
    );
  }

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-white text-slate-900 lg:flex-row" dir="rtl">
      {/* Left: Activity Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-primary flex items-center justify-center text-white font-bold text-lg">א</div>
          <div>
            <h1 className="text-xl font-bold">{BRAND.name} — קופה</h1>
            <p className="text-slate-400 text-sm">בחר פעילות או מוצר להוספה לסל</p>
          </div>
        </div>
        <div className="mb-4 flex flex-wrap gap-2">
          <button className={`rounded-lg px-4 py-2 ${catalogTab==='service'?'bg-primary text-white':'bg-slate-100'}`} onClick={()=>setCatalogTab('service')}>פעילויות ושירותים</button>
          <button className={`rounded-lg px-4 py-2 ${catalogTab==='product'?'bg-primary text-white':'bg-slate-100'}`} onClick={()=>setCatalogTab('product')}>מוצרים</button>
        </div>
        {catalogTab==='service'?<>
          <CategorySelector label="קטגוריות פעילויות ושירותים" categories={activityCategories}
            selected={activityCategory} onSelect={setActivityCategory}/>
          {visibleActivities.length ? <ActivityGrid activities={visibleActivities} onAdd={addToCart}/>
            : <p className="py-8 text-center text-slate-500">לא נמצאו פעילויות בקטגוריה שנבחרה.</p>}
        </>:<>
          <CategorySelector label="קטגוריות מוצרים" categories={productCategories}
            selected={productCategory} onSelect={setProductCategory}/>
          <input type="search" aria-label="חיפוש מוצר בקופה" placeholder="חיפוש מוצר לפי שם"
            value={productSearch} onChange={event => setProductSearch(event.target.value)}
            className="mb-4 w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-slate-900"/>
          {visibleProducts.length ? <ProductGrid products={visibleProducts} onAdd={addProduct}/>
            : <p className="py-8 text-center text-slate-500">לא נמצאו מוצרים בקטגוריה ובחיפוש שנבחרו.</p>}
        </>}
      </div>

      {/* Right: Cart */}
      <div className="flex max-h-[44dvh] min-h-0 w-full flex-col overflow-y-auto border-t border-slate-200 bg-slate-50 lg:max-h-none lg:w-80 lg:overflow-hidden lg:border-r lg:border-t-0">
        <Cart
          items={cartItems}
          subtotal={subtotal}
          discount={discount}
          discountAmount={discountAmount}
          discountValid={discountValid}
          total={total}
          linkedOrder={linkedOrder}
          onLinkOrder={order => order?.id
            ? navigate(`/cashregister?orderId=${encodeURIComponent(order.id)}`)
            : setLinkedOrder(null)}
          onSetDiscount={setDiscount}
          onUpdateQty={updateQty}
          onUpdatePrice={updatePrice}
          onRemove={removeItem}
          onCheckout={() => setScreen("payment")}
        />
      </div>
    </div>
  );
}
