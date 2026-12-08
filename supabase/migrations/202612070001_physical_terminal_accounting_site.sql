-- Prepare site-bound CT20 workstations without changing the active 004 assignment.
-- New devices cannot be enabled or reserve a payment until their accounting site is set.
BEGIN;

ALTER TABLE public.physical_terminal_devices ADD COLUMN serial_number text;
UPDATE public.physical_terminal_devices
  SET serial_number = CASE register_number
    WHEN '003' THEN 'N860W0Y7512'
    WHEN '004' THEN 'CT20P122138'
    WHEN '005' THEN 'CT20P122136'
    WHEN '006' THEN 'CT20P122133'
  END;
ALTER TABLE public.physical_terminal_devices
  ALTER COLUMN serial_number SET NOT NULL,
  ADD CONSTRAINT physical_device_serial_unique UNIQUE (serial_number),
  ADD CONSTRAINT physical_device_serial_mapping CHECK (
    (register_number='003' AND serial_number='N860W0Y7512') OR
    (register_number='004' AND serial_number='CT20P122138') OR
    (register_number='005' AND serial_number='CT20P122136') OR
    (register_number='006' AND serial_number='CT20P122133'));
ALTER TABLE public.physical_terminal_devices
  ADD COLUMN accounting_site text
  CHECK (accounting_site IN ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה'));
UPDATE public.physical_terminal_devices
  SET accounting_site = CASE register_number
    WHEN '003' THEN 'פודטראק'
    WHEN '005' THEN 'טבריה'
    WHEN '006' THEN 'קפה אקסטרים'
  END
  WHERE register_number IN ('003','005','006');
ALTER TABLE public.physical_terminal_devices
  ADD CONSTRAINT physical_new_device_site_required
  CHECK (register_number='004' OR NOT enabled OR accounting_site IS NOT NULL),
  ADD CONSTRAINT physical_n86_requires_separate_acceptance
  CHECK (register_number<>'003' OR NOT enabled),
  ADD CONSTRAINT physical_device_accounting_site_mapping CHECK (
    accounting_site IS NULL OR register_number='004' OR
    (register_number='003' AND accounting_site='פודטראק') OR
    (register_number='005' AND accounting_site='טבריה') OR
    (register_number='006' AND accounting_site='קפה אקסטרים'));

CREATE FUNCTION public.guard_physical_device_site_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  -- Keep the established 004 administrative behavior intact.
  IF OLD.register_number='004' THEN RETURN NEW; END IF;
  IF OLD.accounting_site IS DISTINCT FROM NEW.accounting_site OR
     OLD.cash_register_code IS DISTINCT FROM NEW.cash_register_code THEN
    IF OLD.enabled OR EXISTS (
      SELECT 1 FROM public.physical_payment_intents i
      WHERE i.register_number=OLD.register_number
        AND i.state IN ('reserved','dispatching','pending','uncertain','approved'))
    THEN RAISE EXCEPTION 'physical_assignment_in_use' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_physical_device_site_change
  BEFORE UPDATE OF accounting_site,cash_register_code ON public.physical_terminal_devices
  FOR EACH ROW EXECUTE FUNCTION public.guard_physical_device_site_change();
REVOKE ALL ON FUNCTION public.guard_physical_device_site_change()
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.guard_physical_intent_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE assigned_site text; assigned_workstation text; device_enabled boolean;
  payment_site text; payment_order_id uuid;
BEGIN
  -- This guard prepares new assignments only. The approved 004 path keeps
  -- its existing reservation and role checks unchanged.
  IF NEW.register_number='004' THEN RETURN NEW; END IF;
  SELECT d.accounting_site,d.cash_register_code,d.enabled
    INTO assigned_site,assigned_workstation,device_enabled
    FROM public.physical_terminal_devices d WHERE d.register_number=NEW.register_number;
  IF device_enabled IS DISTINCT FROM true OR
     assigned_workstation IS DISTINCT FROM NEW.workstation_code THEN
    RAISE EXCEPTION 'physical_assignment_mismatch' USING ERRCODE='23514';
  END IF;
  IF NEW.register_number<>'004' AND assigned_site IS NULL THEN
    RAISE EXCEPTION 'physical_site_required' USING ERRCODE='23514';
  END IF;
  IF assigned_site IS NOT NULL THEN
    SELECT p.order_id,p.checkout_snapshot->>'site'
      INTO payment_order_id,payment_site
      FROM public.payment_transactions p WHERE p.id=NEW.payment_id;
    -- Existing-order reservations freeze the order ID, but their checkout
    -- snapshot does not contain a top-level site. Use the locked order row.
    IF payment_order_id IS NOT NULL THEN
      SELECT o.site INTO payment_site FROM public.orders o
        WHERE o.id=payment_order_id;
    END IF;
    IF payment_site IS DISTINCT FROM assigned_site OR
       (NEW.checkout_snapshot ? 'site' AND
        NEW.checkout_snapshot->>'site' IS DISTINCT FROM assigned_site) THEN
      RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_physical_intent_site BEFORE INSERT ON public.physical_payment_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_physical_intent_site();
REVOKE ALL ON FUNCTION public.guard_physical_intent_site()
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.list_physical_terminal_settings()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE settings jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'administrator_required' USING ERRCODE='42501';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'registerNumber',d.register_number,'model',d.model,'serialNumber',d.serial_number,'label',d.label,
    'enabled',d.enabled,'cashRegisterCode',d.cash_register_code,
    'accountingSite',d.accounting_site
  ) ORDER BY d.register_number),'[]'::jsonb) INTO settings
  FROM public.physical_terminal_devices d;
  RETURN settings;
END $$;

CREATE FUNCTION public.save_physical_terminal_setting_with_site(
  p_register_number text,p_label text,p_enabled boolean,
  p_cash_register_code text,p_accounting_site text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE device public.physical_terminal_devices%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'administrator_required' USING ERRCODE='42501';
  END IF;
  IF p_register_number NOT IN ('005','006') OR
     p_label IS NULL OR p_label<>btrim(p_label) OR length(p_label) NOT BETWEEN 1 AND 80 OR
     p_label ~ '[[:cntrl:]]' OR p_enabled IS NULL OR
     (p_enabled AND (p_cash_register_code IS NULL OR p_accounting_site IS NULL)) OR
     (p_accounting_site IS NOT NULL AND p_accounting_site NOT IN
       ('עכו','טבריה','נוף הגליל','שטח','פודטראק','קפה אקסטרים','ויה פרטה')) THEN
    RAISE EXCEPTION 'physical_setting_invalid' USING ERRCODE='23514';
  END IF;
  IF p_accounting_site IS NOT NULL AND
    ((p_register_number='005' AND p_accounting_site<>'טבריה') OR
     (p_register_number='006' AND p_accounting_site<>'קפה אקסטרים')) THEN
    RAISE EXCEPTION 'physical_site_mismatch' USING ERRCODE='23514';
  END IF;
  IF p_cash_register_code IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.cash_registers WHERE code=p_cash_register_code AND active FOR SHARE
  ) THEN RAISE EXCEPTION 'physical_workstation_unavailable' USING ERRCODE='23514'; END IF;
  UPDATE public.physical_terminal_devices
    SET label=p_label,enabled=p_enabled,cash_register_code=p_cash_register_code,
      accounting_site=p_accounting_site,updated_at=clock_timestamp(),updated_by=auth.uid()
    WHERE register_number=p_register_number RETURNING * INTO device;
  IF NOT FOUND THEN RAISE EXCEPTION 'physical_device_unknown' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object(
    'registerNumber',device.register_number,'model',device.model,'serialNumber',device.serial_number,'label',device.label,
    'enabled',device.enabled,'cashRegisterCode',device.cash_register_code,
    'accountingSite',device.accounting_site);
END $$;
REVOKE ALL ON FUNCTION public.save_physical_terminal_setting_with_site(text,text,boolean,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.save_physical_terminal_setting_with_site(text,text,boolean,text,text)
  TO authenticated;

COMMIT;
