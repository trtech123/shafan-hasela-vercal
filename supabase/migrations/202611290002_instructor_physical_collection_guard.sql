-- Keep historical intents and their recovery path intact. Reject only new
-- physical reservations created for roles without collection authority.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $$ BEGIN
  IF to_regclass('public.physical_payment_intents') IS NULL OR
     to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'physical_collection_schema_missing' USING ERRCODE = 'P0001';
  END IF;
END $$;

CREATE FUNCTION public.guard_physical_collection_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE actor_role text;
BEGIN
  SELECT p.role::text INTO actor_role FROM public.profiles p WHERE p.id = NEW.created_by;
  IF actor_role IS NULL OR actor_role NOT IN ('admin', 'operations', 'cashier') THEN
    RAISE EXCEPTION 'physical_collection_forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_physical_collection_role()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_physical_collection_role
  BEFORE INSERT ON public.physical_payment_intents
  FOR EACH ROW EXECUTE FUNCTION public.guard_physical_collection_role();

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.physical_payment_intents'::regclass
      AND t.tgname = 'guard_physical_collection_role' AND NOT t.tgisinternal
  ) THEN RAISE EXCEPTION 'physical_collection_guard_missing' USING ERRCODE = 'P0001'; END IF;
END $$;
COMMIT;
