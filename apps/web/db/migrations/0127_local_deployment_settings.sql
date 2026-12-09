CREATE TABLE "deployment_settings" (
  "singleton" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
  "service_mode" text DEFAULT 'active' NOT NULL,
  "maintenance_message" text,
  "seat_limit" integer,
  "module_ids" text[] DEFAULT ARRAY['advancedRoles', 'documentation']::text[] NOT NULL,
  "revision" bigint DEFAULT 1 NOT NULL,
  "updated_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "deployment_settings_singleton_check" CHECK ("singleton" = 1),
  CONSTRAINT "deployment_settings_service_mode_check" CHECK ("service_mode" IN ('active', 'read_only', 'maintenance')),
  CONSTRAINT "deployment_settings_message_len_check" CHECK ("maintenance_message" IS NULL OR char_length("maintenance_message") <= 500),
  CONSTRAINT "deployment_settings_seat_limit_check" CHECK ("seat_limit" IS NULL OR "seat_limit" BETWEEN 1 AND 100000),
  CONSTRAINT "deployment_settings_revision_check" CHECK ("revision" >= 1)
);
--> statement-breakpoint
INSERT INTO "deployment_settings" (
  "singleton", "service_mode", "maintenance_message", "seat_limit", "module_ids", "revision", "updated_by", "updated_at"
)
SELECT
  1,
  CASE
    WHEN state.current_revision > 0
      AND state.canonical_payload IS NOT NULL
      AND state.canonical_payload::jsonb ->> 'schemaVersion' = '3'
      AND (state.canonical_payload::jsonb ->> 'serviceEnabled') IS DISTINCT FROM 'true'
    THEN 'maintenance'
    ELSE 'active'
  END,
  NULL,
  CASE WHEN state.current_revision > 0 AND state.seat_limit BETWEEN 1 AND 100000 THEN state.seat_limit ELSE NULL END,
  CASE
    WHEN state.current_revision > 0 THEN
      CASE
        WHEN state.module_ids IS NULL THEN ARRAY['advancedRoles', 'documentation']::text[]
        ELSE COALESCE(
          (
            SELECT array_agg(m ORDER BY m)
            FROM (
              SELECT DISTINCT m
              FROM unnest(state.module_ids) AS m
              WHERE m = ANY(ARRAY['projects', 'salesOrders', 'finance', 'forecast', 'audit', 'advancedRoles', 'documentation']::text[])
            ) filtered_modules
          ),
          ARRAY[]::text[]
        )
      END
    ELSE ARRAY['advancedRoles', 'documentation']::text[]
  END,
  1,
  NULL,
  now()
FROM public.deployment_control_state state
WHERE state.singleton = 1
ON CONFLICT ("singleton") DO NOTHING;
--> statement-breakpoint
INSERT INTO "deployment_settings" (
  "singleton", "service_mode", "maintenance_message", "seat_limit", "module_ids", "revision", "updated_by", "updated_at"
)
VALUES (1, 'active', NULL, NULL, ARRAY['advancedRoles', 'documentation']::text[], 1, NULL, now())
ON CONFLICT ("singleton") DO NOTHING;
--> statement-breakpoint
ALTER TABLE "deployment_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deployment_settings" FORCE ROW LEVEL SECURITY;
REVOKE ALL ON "deployment_settings" FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION read_deployment_settings()
RETURNS TABLE(
  service_mode text,
  maintenance_message text,
  seat_limit integer,
  module_ids text[],
  revision bigint,
  updated_by text,
  updated_at timestamp with time zone
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    settings.service_mode,
    settings.maintenance_message,
    settings.seat_limit,
    settings.module_ids,
    settings.revision,
    settings.updated_by,
    settings.updated_at
  FROM public.deployment_settings settings
  WHERE settings.singleton = 1;
$$;
--> statement-breakpoint
CREATE FUNCTION update_deployment_settings(
  p_actor_user_id text,
  p_service_mode text,
  p_maintenance_message text,
  p_seat_limit integer,
  p_module_ids text[],
  p_expected_revision bigint
)
RETURNS TABLE(
  service_mode text,
  maintenance_message text,
  seat_limit integer,
  module_ids text[],
  revision bigint,
  updated_by text,
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_state public.deployment_settings%ROWTYPE;
  counts record;
  normalized_message text;
  deduped_modules text[];
BEGIN
  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public."user" actor
    WHERE actor.id = p_actor_user_id
      AND actor.is_superadmin = true
      AND actor.is_vendor_support IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'platform master authorization required';
  END IF;

  IF p_service_mode IS NULL OR p_service_mode NOT IN ('active', 'read_only', 'maintenance') THEN
    RAISE EXCEPTION 'invalid service mode';
  END IF;

  normalized_message := NULLIF(pg_catalog.btrim(p_maintenance_message), '');
  IF normalized_message IS NOT NULL AND pg_catalog.char_length(normalized_message) > 500 THEN
    RAISE EXCEPTION 'maintenance message exceeds 500 characters';
  END IF;

  IF p_seat_limit IS NOT NULL AND (p_seat_limit < 1 OR p_seat_limit > 100000) THEN
    RAISE EXCEPTION 'invalid seat limit';
  END IF;

  IF p_module_ids IS NULL THEN
    RAISE EXCEPTION 'module list is required';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(p_module_ids) AS m
    WHERE m IS NULL OR m <> ALL(ARRAY['projects', 'salesOrders', 'finance', 'forecast', 'audit', 'advancedRoles', 'documentation']::text[])
  ) THEN
    RAISE EXCEPTION 'unknown module id';
  END IF;

  SELECT COALESCE(array_agg(m ORDER BY ord), ARRAY[]::text[])
  INTO deduped_modules
  FROM (
    SELECT m, MIN(ord) AS ord
    FROM unnest(p_module_ids) WITH ORDINALITY AS u(m, ord)
    GROUP BY m
  ) deduped;

  IF pg_catalog.cardinality(deduped_modules) <> pg_catalog.cardinality(p_module_ids) THEN
    RAISE EXCEPTION 'duplicate module id';
  END IF;

  IF ('salesOrders' = ANY(deduped_modules) AND NOT ('projects' = ANY(deduped_modules)))
    OR ('finance' = ANY(deduped_modules) AND (NOT ('projects' = ANY(deduped_modules)) OR NOT ('salesOrders' = ANY(deduped_modules))))
  THEN
    RAISE EXCEPTION 'invalid module dependencies';
  END IF;

  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  SELECT * INTO current_state FROM public.deployment_settings WHERE singleton = 1 FOR UPDATE;
  IF current_state.singleton IS NULL THEN
    RAISE EXCEPTION 'deployment settings row is missing';
  END IF;

  IF current_state.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'deployment settings changed concurrently';
  END IF;

  IF p_seat_limit IS NOT NULL THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(pg_catalog.statement_timestamp());
    IF counts.occupied_user_count + counts.reserved_invitation_count > p_seat_limit THEN
      RAISE EXCEPTION 'seat limit cannot be lower than current seat usage (% active + % reserved)',
        counts.occupied_user_count, counts.reserved_invitation_count;
    END IF;
  END IF;

  RETURN QUERY
  UPDATE public.deployment_settings settings
  SET
    service_mode = p_service_mode,
    maintenance_message = normalized_message,
    seat_limit = p_seat_limit,
    module_ids = deduped_modules,
    revision = settings.revision + 1,
    updated_by = p_actor_user_id,
    updated_at = pg_catalog.now()
  WHERE settings.singleton = 1
  RETURNING
    settings.service_mode,
    settings.maintenance_message,
    settings.seat_limit,
    settings.module_ids,
    settings.revision,
    settings.updated_by,
    settings.updated_at;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION read_platform_system_metadata(p_actor_user_id text)
RETURNS TABLE(
  migration_version text,
  migration_published_at timestamp with time zone,
  configured_owner_email text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public."user" actor
    WHERE actor.id = p_actor_user_id
      AND actor.is_superadmin = true
      AND actor.is_vendor_support IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'platform master authorization required';
  END IF;

  RETURN QUERY
  SELECT
    (SELECT meta.migration_version FROM public.deployment_runtime_metadata meta WHERE meta.singleton = 1),
    (SELECT meta.published_at FROM public.deployment_runtime_metadata meta WHERE meta.singleton = 1),
    (SELECT boot.configured_owner_email FROM public.deployment_bootstrap_state boot WHERE boot.singleton = 1);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION revoke_platform_invitation(
  p_actor_user_id text,
  p_tenant_id text,
  p_invitation_id uuid,
  p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean,
  reason text,
  occupied_user_count bigint,
  reserved_invitation_count bigint,
  seat_limit integer,
  overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  counts record;
  access record;
  invite_existed boolean := false;
BEGIN
  IF p_actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public."user" actor
    WHERE actor.id = p_actor_user_id
      AND actor.is_superadmin = true
      AND actor.is_vendor_support IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'platform master authorization required';
  END IF;

  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.pending_invites
    WHERE id = p_invitation_id AND tenant_id = p_tenant_id
  ) THEN
    invite_existed := true;
    UPDATE public.deployment_seat_reservations
    SET
      status = 'released',
      released_at = p_now,
      updated_at = p_now,
      consumed_user_id = NULL,
      consumed_at = NULL,
      expired_at = NULL
    WHERE invitation_id = p_invitation_id::text
      AND status = 'reserved';

    DELETE FROM public.pending_invites
    WHERE id = p_invitation_id AND tenant_id = p_tenant_id;

    INSERT INTO public.audit_log (
      tenant_id, actor_user_id, actor_member_id, action, entity_type, entity_id
    ) VALUES (
      p_tenant_id, p_actor_user_id, NULL, 'member.invite_revoked', 'pending_invite', p_invitation_id::text
    );
  END IF;

  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  RETURN QUERY SELECT
    true,
    CASE WHEN invite_existed THEN 'allowed'::text ELSE 'idempotent'::text END,
    counts.occupied_user_count,
    counts.reserved_invitation_count,
    access.seat_limit,
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION deployment_seat_access(p_now timestamp with time zone)
RETURNS TABLE(access_mode text, write_allowed boolean, seat_limit integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    settings.service_mode AS access_mode,
    settings.service_mode = 'active' AS write_allowed,
    settings.seat_limit
  FROM public.deployment_settings settings
  WHERE settings.singleton = 1;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION read_deployment_seat_usage(p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp())
RETURNS TABLE(
  occupied_user_count bigint,
  reserved_invitation_count bigint,
  seat_limit integer,
  access_mode text,
  write_allowed boolean,
  overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  RETURN QUERY SELECT
    counts.occupied_user_count,
    counts.reserved_invitation_count,
    access.seat_limit,
    COALESCE(access.access_mode, 'read_only'),
    COALESCE(access.write_allowed, false),
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reserve_deployment_seat(
  p_invitation_id text,
  p_normalized_email text,
  p_expires_at timestamp with time zone,
  p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE counts record; access record; decision boolean; decision_reason text;
BEGIN
  IF p_normalized_email <> pg_catalog.lower(pg_catalog.btrim(p_normalized_email))
    OR p_normalized_email ~ '[[:cntrl:][:space:]]'
    OR length(p_normalized_email) NOT BETWEEN 3 AND 320
    OR p_expires_at <= p_now THEN
    RAISE EXCEPTION 'invalid deployment seat reservation';
  END IF;
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  UPDATE public.deployment_seat_reservations SET status = 'expired', expired_at = p_now, updated_at = p_now
    WHERE status = 'reserved' AND expires_at <= p_now;
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now, NULL, NULL, p_invitation_id, p_normalized_email);
  decision := COALESCE(access.write_allowed, false)
    AND (access.seat_limit IS NULL OR counts.occupied_user_count + counts.reserved_invitation_count <= access.seat_limit);
  decision_reason := CASE
    WHEN NOT COALESCE(access.write_allowed, false) THEN COALESCE(access.access_mode, 'read_only')
    WHEN NOT decision THEN 'seat_limit'
    ELSE 'allowed'
  END;
  IF decision THEN
    INSERT INTO public.deployment_seat_reservations (
      invitation_id, normalized_email, status, expires_at, created_at, updated_at,
      consumed_user_id, consumed_at, released_at, expired_at
    ) VALUES (p_invitation_id, p_normalized_email, 'reserved', p_expires_at, p_now, p_now, NULL, NULL, NULL, NULL)
    ON CONFLICT (invitation_id) DO UPDATE SET
      normalized_email = excluded.normalized_email, status = 'reserved', expires_at = excluded.expires_at,
      updated_at = excluded.updated_at, consumed_user_id = NULL, consumed_at = NULL, released_at = NULL, expired_at = NULL;
    PERFORM pg_catalog.set_config('app.deployment_seat_invitation_id', p_invitation_id, true);
  END IF;
  RETURN QUERY SELECT decision, decision_reason, counts.occupied_user_count,
    counts.reserved_invitation_count, access.seat_limit,
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION activate_deployment_seat(
  p_member_id text,
  p_user_id text,
  p_invitation_id text DEFAULT NULL,
  p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE counts record; access record; decision boolean; decision_reason text; target record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  UPDATE public.deployment_seat_reservations SET status = 'expired', expired_at = p_now, updated_at = p_now
    WHERE status = 'reserved' AND expires_at <= p_now;
  SELECT id, is_superadmin, is_vendor_support INTO target FROM public."user" WHERE id = p_user_id;
  IF target.id IS NULL THEN RAISE EXCEPTION 'deployment seat user not found'; END IF;
  IF target.is_vendor_support THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT false, 'vendor_support_no_membership'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit, false;
    RETURN;
  END IF;
  IF target.is_superadmin AND NOT EXISTS (
    SELECT 1 FROM public.member existing
    WHERE existing.id = p_member_id AND existing.user_id = p_user_id
  ) THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT false, 'platform_master_existing_only'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit, false;
    RETURN;
  END IF;
  IF p_invitation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.deployment_seat_reservations reservation
    WHERE reservation.invitation_id = p_invitation_id
      AND ((reservation.status = 'reserved' AND reservation.expires_at > p_now)
        OR (reservation.status = 'consumed' AND reservation.consumed_user_id = p_user_id))
  ) THEN
    RAISE EXCEPTION 'deployment seat invitation is not live';
  END IF;
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now, NULL, p_user_id, p_invitation_id, NULL);
  decision := COALESCE(access.write_allowed, false)
    AND (access.seat_limit IS NULL OR counts.occupied_user_count + counts.reserved_invitation_count <= access.seat_limit);
  decision_reason := CASE
    WHEN NOT COALESCE(access.write_allowed, false) THEN COALESCE(access.access_mode, 'read_only')
    WHEN NOT decision THEN 'seat_limit'
    ELSE 'allowed'
  END;
  IF decision THEN
    IF p_invitation_id IS NOT NULL THEN
      UPDATE public.deployment_seat_reservations SET status = 'consumed', consumed_user_id = p_user_id,
        consumed_at = p_now, updated_at = p_now, released_at = NULL, expired_at = NULL
      WHERE invitation_id = p_invitation_id AND status <> 'consumed';
      PERFORM pg_catalog.set_config('app.deployment_seat_invitation_id', p_invitation_id, true);
    END IF;
    PERFORM pg_catalog.set_config('app.deployment_seat_member_id', p_member_id, true);
  END IF;
  RETURN QUERY SELECT decision, decision_reason, counts.occupied_user_count,
    counts.reserved_invitation_count, access.seat_limit,
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION release_deployment_membership_seat(
  p_member_id text,
  p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now, p_member_id, NULL, NULL, NULL);
  IF COALESCE(access.write_allowed, false) THEN
    PERFORM pg_catalog.set_config('app.deployment_seat_member_id', p_member_id, true);
  END IF;
  RETURN QUERY SELECT
    COALESCE(access.write_allowed, false),
    CASE WHEN COALESCE(access.write_allowed, false) THEN 'allowed' ELSE COALESCE(access.access_mode, 'read_only') END,
    counts.occupied_user_count,
    counts.reserved_invitation_count,
    access.seat_limit,
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION release_deployment_invitation_seat(
  p_invitation_id text,
  p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE counts record; access record; current_status public.deployment_seat_reservation_status;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  SELECT status INTO current_status FROM public.deployment_seat_reservations WHERE invitation_id = p_invitation_id;
  SELECT * INTO access FROM public.deployment_seat_access(p_now);
  SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now, NULL, NULL, p_invitation_id, NULL);
  IF current_status IN ('released', 'expired', 'consumed') OR current_status IS NULL THEN
    RETURN QUERY SELECT true, 'idempotent'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit,
      (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
    RETURN;
  END IF;
  IF COALESCE(access.write_allowed, false) THEN
    UPDATE public.deployment_seat_reservations SET status = 'released', released_at = p_now,
      updated_at = p_now, consumed_user_id = NULL, consumed_at = NULL, expired_at = NULL
    WHERE invitation_id = p_invitation_id;
    PERFORM pg_catalog.set_config('app.deployment_seat_invitation_id', p_invitation_id, true);
  END IF;
  RETURN QUERY SELECT
    COALESCE(access.write_allowed, false),
    CASE WHEN COALESCE(access.write_allowed, false) THEN 'allowed' ELSE COALESCE(access.access_mode, 'read_only') END,
    counts.occupied_user_count,
    counts.reserved_invitation_count,
    access.seat_limit,
    (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION perform_deployment_invitation_reservation(
  p_invitation_id uuid,
  p_tenant_id text,
  p_normalized_email text,
  p_role_id uuid,
  p_tier_level integer,
  p_invited_by_member_id text,
  p_actor_user_id text,
  p_actor_member_id text,
  p_expires_at timestamp with time zone,
  p_now timestamp with time zone
)
RETURNS TABLE(
  effective_invitation_id uuid, allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE decision record; chosen_id uuid; counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.organization WHERE id = p_tenant_id) THEN
    RAISE EXCEPTION 'deployment seat tenant not found';
  END IF;
  IF p_role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.roles WHERE id = p_role_id AND tenant_id = p_tenant_id
  ) THEN RAISE EXCEPTION 'deployment seat role not found'; END IF;
  IF p_invited_by_member_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.member WHERE id = p_invited_by_member_id AND organization_id = p_tenant_id
  ) THEN RAISE EXCEPTION 'deployment seat inviter not found'; END IF;
  SELECT invite.id INTO chosen_id FROM public.pending_invites invite
    WHERE invite.tenant_id = p_tenant_id AND invite.normalized_email = p_normalized_email LIMIT 1;
  chosen_id := COALESCE(chosen_id, p_invitation_id);
  IF chosen_id = p_invitation_id
    AND EXISTS (
      SELECT 1 FROM public.pending_invites invite
      WHERE invite.id = chosen_id AND invite.tenant_id = p_tenant_id
        AND invite.normalized_email = p_normalized_email AND invite.expires_at > p_now
    )
    AND EXISTS (
      SELECT 1 FROM public.deployment_seat_reservations reservation
      WHERE reservation.invitation_id = chosen_id::text
        AND reservation.normalized_email = p_normalized_email
        AND reservation.status = 'reserved' AND reservation.expires_at > p_now
    ) THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT chosen_id, true, 'idempotent'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit,
      (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
    RETURN;
  END IF;
  SELECT * INTO decision FROM public.reserve_deployment_seat(
    chosen_id::text, p_normalized_email, p_expires_at, p_now
  );
  IF decision.allowed THEN
    INSERT INTO public.pending_invites (
      id, tenant_id, email, normalized_email, role_id, tier_level,
      invited_by_member_id, expires_at, created_at, updated_at
    ) VALUES (
      chosen_id, p_tenant_id, p_normalized_email, p_normalized_email, p_role_id,
      p_tier_level, p_invited_by_member_id, p_expires_at, p_now, p_now
    ) ON CONFLICT (tenant_id, normalized_email) DO UPDATE SET
      email = excluded.email, role_id = excluded.role_id, tier_level = excluded.tier_level,
      invited_by_member_id = excluded.invited_by_member_id, expires_at = excluded.expires_at,
      updated_at = excluded.updated_at;
    INSERT INTO public.audit_log (
      tenant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, after
    ) VALUES (
      p_tenant_id, p_actor_user_id, p_actor_member_id, 'member.invited',
      'pending_invite', chosen_id::text,
      pg_catalog.jsonb_build_object('roleId', p_role_id, 'expiresAt', p_expires_at)
    );
  END IF;
  RETURN QUERY SELECT chosen_id, decision.allowed, decision.reason, decision.occupied_user_count,
    decision.reserved_invitation_count, decision.seat_limit, decision.overage;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION perform_deployment_membership_activation(
  p_tenant_id text, p_user_id text, p_member_id text, p_role_id uuid,
  p_tier_level integer, p_invitation_id uuid, p_actor_user_id text,
  p_actor_member_id text, p_now timestamp with time zone
)
RETURNS TABLE(
  effective_member_id text, allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  decision record; target record; existing_member_id text; chosen_member_id text; chosen_invitation_id uuid;
  chosen_role_id uuid := p_role_id; chosen_tier_level integer := p_tier_level;
  counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  SELECT id, email, is_superadmin, is_vendor_support INTO target FROM public."user" WHERE id = p_user_id;
  IF target.id IS NULL THEN RAISE EXCEPTION 'deployment seat user not found'; END IF;
  IF p_role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.roles WHERE id = p_role_id AND tenant_id = p_tenant_id
  ) THEN RAISE EXCEPTION 'deployment seat role not found'; END IF;
  SELECT id INTO existing_member_id FROM public.member
    WHERE organization_id = p_tenant_id AND user_id = p_user_id LIMIT 1;
  chosen_member_id := COALESCE(existing_member_id, p_member_id);
  IF p_invitation_id IS NULL AND existing_member_id IS NOT NULL
    AND NOT target.is_vendor_support AND EXISTS (
      SELECT 1 FROM public.membership_profiles profile
      WHERE profile.member_id = existing_member_id AND profile.tenant_id = p_tenant_id
        AND profile.status = 'active'
    ) THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT existing_member_id, true, 'idempotent'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit,
      (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.member WHERE id = chosen_member_id
      AND (organization_id <> p_tenant_id OR user_id <> p_user_id)
  ) THEN RAISE EXCEPTION 'deployment membership identity collision'; END IF;
  IF p_invitation_id IS NOT NULL THEN
    SELECT invite.id, invite.role_id, invite.tier_level
      INTO chosen_invitation_id, chosen_role_id, chosen_tier_level
      FROM public.pending_invites invite
      WHERE invite.id = p_invitation_id AND invite.tenant_id = p_tenant_id
        AND invite.normalized_email = pg_catalog.lower(pg_catalog.btrim(target.email))
        AND invite.expires_at > p_now;
    IF chosen_invitation_id IS NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.membership_profiles profile
        WHERE profile.member_id = chosen_member_id AND profile.tenant_id = p_tenant_id
          AND profile.status = 'active'
      ) THEN
        SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
        SELECT * INTO access FROM public.deployment_seat_access(p_now);
        RETURN QUERY SELECT chosen_member_id, true, 'idempotent'::text, counts.occupied_user_count,
          counts.reserved_invitation_count, access.seat_limit,
          (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
        RETURN;
      END IF;
      RAISE EXCEPTION 'deployment seat invitation is not live';
    END IF;
  ELSE
    SELECT invite.id INTO chosen_invitation_id FROM public.pending_invites invite
      WHERE invite.tenant_id = p_tenant_id
        AND invite.normalized_email = pg_catalog.lower(pg_catalog.btrim(target.email))
        AND invite.expires_at > p_now LIMIT 1;
  END IF;
  IF chosen_role_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.roles WHERE id = chosen_role_id AND tenant_id = p_tenant_id
  ) THEN RAISE EXCEPTION 'deployment seat invitation role not found'; END IF;
  SELECT * INTO decision FROM public.activate_deployment_seat(
    chosen_member_id, p_user_id, chosen_invitation_id::text, p_now
  );
  IF decision.allowed THEN
    INSERT INTO public.member (id, organization_id, user_id, role, created_at)
      VALUES (chosen_member_id, p_tenant_id, p_user_id, 'member', p_now)
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.membership_profiles (
      member_id, tenant_id, role_id, tier_level, status, created_at, updated_at
    ) VALUES (
      chosen_member_id, p_tenant_id, chosen_role_id, chosen_tier_level, 'active', p_now, p_now
    ) ON CONFLICT (member_id) DO UPDATE SET
      role_id = excluded.role_id, tier_level = excluded.tier_level,
      status = 'active', updated_at = excluded.updated_at;
    DELETE FROM public.member_roles WHERE member_id = chosen_member_id;
    IF chosen_role_id IS NOT NULL THEN
      INSERT INTO public.member_roles (tenant_id, member_id, role_id)
        VALUES (p_tenant_id, chosen_member_id, chosen_role_id) ON CONFLICT DO NOTHING;
    END IF;
    IF chosen_invitation_id IS NOT NULL THEN
      DELETE FROM public.pending_invites WHERE id = chosen_invitation_id AND tenant_id = p_tenant_id;
    END IF;
    INSERT INTO public.audit_log (
      tenant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, after
    ) VALUES (
      p_tenant_id, p_actor_user_id, p_actor_member_id,
      CASE WHEN p_invitation_id IS NULL THEN 'member.added' ELSE 'member.invite_consumed' END,
      'member', chosen_member_id, pg_catalog.jsonb_build_object('roleId', chosen_role_id)
    );
  END IF;
  RETURN QUERY SELECT chosen_member_id, decision.allowed, decision.reason, decision.occupied_user_count,
    decision.reserved_invitation_count, decision.seat_limit, decision.overage;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION change_deployment_membership(
  p_tenant_id text, p_member_id text, p_remove boolean, p_actor_user_id text,
  p_actor_member_id text, p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE decision record; profile_status public.member_status; counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  PERFORM public.require_deployment_seat_actor(p_tenant_id, p_actor_user_id, p_actor_member_id);
  SELECT status INTO profile_status FROM public.membership_profiles
    WHERE member_id = p_member_id AND tenant_id = p_tenant_id;
  IF profile_status IS NULL OR (NOT p_remove AND profile_status = 'disabled') THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT true, 'idempotent'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit,
      (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
    RETURN;
  END IF;
  IF profile_status = 'active' AND EXISTS (
    SELECT 1 FROM public.membership_profiles profile
    WHERE profile.member_id = p_member_id AND profile.tenant_id = p_tenant_id AND (
      EXISTS (SELECT 1 FROM public.roles role
        WHERE role.id = profile.role_id AND role.name = 'Owner' AND role.is_system = true)
      OR EXISTS (SELECT 1 FROM public.member_roles assignment
        JOIN public.roles role ON role.id = assignment.role_id
        WHERE assignment.member_id = profile.member_id AND role.name = 'Owner' AND role.is_system = true)
    )
  ) AND (
    SELECT pg_catalog.count(DISTINCT owner.member_id)
    FROM public.membership_profiles owner
    WHERE owner.tenant_id = p_tenant_id AND owner.status = 'active' AND (
      EXISTS (SELECT 1 FROM public.roles role
        WHERE role.id = owner.role_id AND role.name = 'Owner' AND role.is_system = true)
      OR EXISTS (SELECT 1 FROM public.member_roles assignment
        JOIN public.roles role ON role.id = assignment.role_id
        WHERE assignment.member_id = owner.member_id AND role.name = 'Owner' AND role.is_system = true)
    )
  ) = 1 THEN RAISE EXCEPTION 'cannot remove or disable the last Owner'; END IF;
  SELECT * INTO decision FROM public.release_deployment_membership_seat(p_member_id, p_now);
  IF decision.allowed THEN
    INSERT INTO public.audit_log (
      tenant_id, actor_user_id, actor_member_id, action, entity_type, entity_id, after
    ) VALUES (
      p_tenant_id, p_actor_user_id, p_actor_member_id,
      CASE WHEN p_remove THEN 'member.removed' ELSE 'member.status_changed' END,
      'member', p_member_id,
      CASE WHEN p_remove THEN NULL ELSE pg_catalog.jsonb_build_object('status', 'disabled') END
    );
    IF p_remove THEN
      DELETE FROM public.member_roles WHERE member_id = p_member_id AND tenant_id = p_tenant_id;
      DELETE FROM public.membership_profiles WHERE member_id = p_member_id AND tenant_id = p_tenant_id;
      DELETE FROM public.member WHERE id = p_member_id AND organization_id = p_tenant_id;
    ELSE
      UPDATE public.membership_profiles SET status = 'disabled', updated_at = p_now
        WHERE member_id = p_member_id AND tenant_id = p_tenant_id;
    END IF;
  END IF;
  RETURN QUERY SELECT decision.allowed, decision.reason, decision.occupied_user_count,
    decision.reserved_invitation_count, decision.seat_limit, decision.overage;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION revoke_deployment_invitation(
  p_tenant_id text, p_invitation_id uuid, p_actor_user_id text,
  p_actor_member_id text, p_now timestamp with time zone DEFAULT pg_catalog.statement_timestamp()
)
RETURNS TABLE(
  allowed boolean, reason text, occupied_user_count bigint,
  reserved_invitation_count bigint, seat_limit integer, overage boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE decision record; counts record; access record;
BEGIN
  PERFORM 1 FROM public.deployment_seat_state WHERE singleton = 1 FOR UPDATE;
  PERFORM public.require_deployment_seat_actor(p_tenant_id, p_actor_user_id, p_actor_member_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.pending_invites WHERE id = p_invitation_id AND tenant_id = p_tenant_id
  ) THEN
    SELECT * INTO counts FROM public.deployment_seat_snapshot(p_now);
    SELECT * INTO access FROM public.deployment_seat_access(p_now);
    RETURN QUERY SELECT true, 'idempotent'::text, counts.occupied_user_count,
      counts.reserved_invitation_count, access.seat_limit,
      (access.seat_limit IS NOT NULL AND counts.occupied_user_count + counts.reserved_invitation_count > access.seat_limit);
    RETURN;
  END IF;
  SELECT * INTO decision FROM public.release_deployment_invitation_seat(p_invitation_id::text, p_now);
  IF decision.allowed THEN
    DELETE FROM public.pending_invites WHERE id = p_invitation_id AND tenant_id = p_tenant_id;
    INSERT INTO public.audit_log (tenant_id, actor_user_id, actor_member_id, action, entity_type, entity_id)
    VALUES (p_tenant_id, p_actor_user_id, p_actor_member_id,
      'member.invite_revoked', 'pending_invite', p_invitation_id::text);
  END IF;
  RETURN QUERY SELECT decision.allowed, decision.reason, decision.occupied_user_count,
    decision.reserved_invitation_count, decision.seat_limit, decision.overage;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS deployment_control_state_seat_lock ON deployment_control_state;
DROP TRIGGER IF EXISTS deployment_entitlement_history_no_update ON deployment_entitlement_history;
DROP TRIGGER IF EXISTS deployment_entitlement_history_no_delete ON deployment_entitlement_history;
--> statement-breakpoint
DROP FUNCTION IF EXISTS lock_deployment_seat_state_before_control_write();
DROP FUNCTION IF EXISTS apply_verified_deployment_entitlement(text, text, bigint, text, text, text, text, text, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, public.deployment_subscription_status, integer, text[], timestamp with time zone);
DROP FUNCTION IF EXISTS record_deployment_entitlement_rejection(text, text, bigint, timestamp with time zone);
DROP FUNCTION IF EXISTS read_deployment_entitlement_state(timestamp with time zone);
DROP FUNCTION IF EXISTS deployment_entitlement_history_immutable();
--> statement-breakpoint
DROP TABLE IF EXISTS "deployment_entitlement_history";
DROP TABLE IF EXISTS "deployment_control_state";
DROP TYPE IF EXISTS "entitlement_application_outcome";
DROP TYPE IF EXISTS "deployment_subscription_status";
--> statement-breakpoint
UPDATE deployment_runtime_metadata SET migration_version = '0127', published_at = now() WHERE singleton = 1;
--> statement-breakpoint
REVOKE ALL ON FUNCTION read_deployment_settings() FROM PUBLIC;
REVOKE ALL ON FUNCTION update_deployment_settings(text, text, text, integer, text[], bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION read_platform_system_metadata(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION revoke_platform_invitation(text, text, uuid, timestamp with time zone) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    GRANT EXECUTE ON FUNCTION read_deployment_settings() TO crm_app;
    GRANT EXECUTE ON FUNCTION update_deployment_settings(text, text, text, integer, text[], bigint) TO crm_app;
    GRANT EXECUTE ON FUNCTION read_platform_system_metadata(text) TO crm_app;
    GRANT EXECUTE ON FUNCTION revoke_platform_invitation(text, text, uuid, timestamp with time zone) TO crm_app;
  END IF;
END $$;
