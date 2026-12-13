-- =============================================================================
-- Welcome_game: 0006_fix_database_permissions_and_security.sql
-- Complete Least-Privilege Database Permissions & RLS Security Hardening
-- Safe & non-destructive: preserves ALL existing users, roles, and data.
-- DO NOT run automatically in production — review & run manually in SQL Editor.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. RECORD MANUALLY APPLIED admin_roles PERMISSION & HARDEN HELPER FUNCTIONS
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.admin_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_roles TO authenticated;

CREATE OR REPLACE FUNCTION public.is_admin(check_user uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_roles WHERE user_id = check_user
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin(check_user uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_roles WHERE user_id = check_user AND role = 'super_admin'
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin(uuid) TO authenticated, anon, service_role;

REVOKE ALL ON FUNCTION public.is_super_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin(uuid) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. SCHEMA USAGE (least privilege)
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. SEPARATE PUBLIC PROFILE DATA FROM PRIVATE / MODERATION COLUMNS
-- -----------------------------------------------------------------------------
-- Revoke blanket table privileges on public.profiles so sensitive columns
-- (phone, admin_notes, ban_reason, suspended_until, global_muted_until)
-- can NEVER be read directly by anon or regular authenticated users.
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

-- Grant SELECT ONLY on non-sensitive public profile columns
GRANT SELECT (
  id, username, display_name, avatar_url, bio, country,
  status, last_seen_at, vip_level, created_at
) ON TABLE public.profiles TO anon, authenticated;

-- Grant INSERT only on safe initial columns (user cannot set vip_level/is_banned/admin_notes)
GRANT INSERT (
  id, username, display_name, avatar_url, bio, country
) ON TABLE public.profiles TO authenticated;

-- Grant UPDATE only on safe self-editable columns (cannot edit vip_level, is_banned,
-- ban_reason, suspended_until, global_muted_until, admin_notes, or phone directly)
GRANT UPDATE (
  display_name, bio, avatar_url, country, updated_at
) ON TABLE public.profiles TO authenticated;

-- Replace profiles_update_self policy without fragile self-subqueries
DROP POLICY IF EXISTS profiles_update_self ON public.profiles;
CREATE POLICY profiles_update_self ON public.profiles
  FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Ensure public.profiles has clean SELECT policies (column grants restrict sensitive fields)
DROP POLICY IF EXISTS profiles_select_all ON public.profiles;
CREATE POLICY profiles_select_public ON public.profiles
  FOR SELECT
  USING (true);

-- Explicit safe public_profiles view for discovery / leaderboards
CREATE OR REPLACE VIEW public.public_profiles
WITH (security_invoker = true) AS
SELECT
  id,
  username,
  display_name,
  avatar_url,
  bio,
  country,
  status,
  last_seen_at,
  vip_level,
  created_at
FROM public.profiles;

REVOKE ALL ON TABLE public.public_profiles FROM PUBLIC;
GRANT SELECT ON TABLE public.public_profiles TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. SECURE RPC: SELF PRIVATE STATUS (never exposes admin_notes)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_private_profile()
RETURNS TABLE (
  id uuid,
  phone text,
  is_banned boolean,
  ban_reason text,
  suspended_until timestamptz,
  global_muted_until timestamptz
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT
    p.id,
    p.phone,
    p.is_banned,
    p.ban_reason,
    p.suspended_until,
    p.global_muted_until
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.get_my_private_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. SECURE ADMIN-ONLY RPCs FOR USER LISTING & EXACT DASHBOARD COUNTS
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 100
)
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  avatar_url text,
  bio text,
  country text,
  phone text,
  status text,
  last_seen_at timestamptz,
  vip_level integer,
  is_banned boolean,
  ban_reason text,
  suspended_until timestamptz,
  global_muted_until timestamptz,
  admin_notes text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: administrator access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_url,
    p.bio,
    p.country,
    p.phone,
    p.status,
    p.last_seen_at,
    p.vip_level,
    p.is_banned,
    p.ban_reason,
    p.suspended_until,
    p.global_muted_until,
    p.admin_notes,
    p.created_at
  FROM public.profiles p
  WHERE
    p_search IS NULL
    OR btrim(p_search) = ''
    OR p.username ILIKE '%' || btrim(p_search) || '%'
    OR p.display_name ILIKE '%' || btrim(p_search) || '%'
    OR p.id::text ILIKE '%' || btrim(p_search) || '%'
    OR COALESCE(p.phone, '') ILIKE '%' || btrim(p_search) || '%'
  ORDER BY p.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_users(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_dashboard_counts()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_total_users bigint;
  v_online_users bigint;
  v_banned_users bigint;
  v_active_rooms bigint;
  v_total_payments bigint;
  v_successful_payments bigint;
  v_pending_payments bigint;
  v_revenue_paise bigint;
  v_total_reports bigint;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: administrator access required' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE status IN ('online', 'in_room')), COUNT(*) FILTER (WHERE is_banned)
    INTO v_total_users, v_online_users, v_banned_users
  FROM public.profiles;

  SELECT COUNT(*) INTO v_active_rooms FROM public.rooms WHERE status = 'live';

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE status = 'paid'),
    COUNT(*) FILTER (WHERE status = 'created'),
    COALESCE(SUM(amount_paise) FILTER (WHERE status = 'paid'), 0)
    INTO v_total_payments, v_successful_payments, v_pending_payments, v_revenue_paise
  FROM public.payment_orders;

  SELECT COUNT(*) INTO v_total_reports FROM public.reports;

  RETURN jsonb_build_object(
    'total_users', v_total_users,
    'online_users', v_online_users,
    'banned_users', v_banned_users,
    'active_rooms', v_active_rooms,
    'total_payments', v_total_payments,
    'successful_payments', v_successful_payments,
    'pending_payments', v_pending_payments,
    'revenue_paise', v_revenue_paise,
    'total_reports', v_total_reports
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_dashboard_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_dashboard_counts() TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. LEAST-PRIVILEGE GRANTS FOR ALL OTHER PUBLIC TABLES
--    (Zero blanket GRANT ALL; RLS remains ENABLED on every table)
-- -----------------------------------------------------------------------------

-- Public read-only catalogues & leaderboards
REVOKE ALL ON TABLE public.gifts, public.coin_packages, public.vip_tiers, public.user_levels, public.pk_battles, public.follows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.gifts, public.coin_packages, public.vip_tiers, public.user_levels, public.pk_battles, public.follows TO anon, authenticated;
GRANT INSERT, DELETE ON TABLE public.follows TO authenticated;
GRANT INSERT, UPDATE ON TABLE public.pk_battles TO authenticated;

-- Rooms (hide password_hash from anon/authenticated column SELECT!)
REVOKE ALL ON TABLE public.rooms FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, host_id, title, description, announcement, category, visibility,
  max_participants, status, livekit_room_name, theme, is_trending,
  participant_count, created_at, ended_at
) ON TABLE public.rooms TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.rooms TO authenticated;

-- Room participants, messages, bans
REVOKE ALL ON TABLE public.room_participants, public.room_messages, public.room_bans FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.room_participants TO authenticated;
GRANT SELECT, INSERT ON TABLE public.room_messages TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.room_bans TO authenticated;

-- Social: friendships, blocks, private messages
REVOKE ALL ON TABLE public.friendships, public.user_blocks, public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.friendships TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_blocks TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.messages TO authenticated;

-- Economy & immutable ledgers (READ-ONLY for clients; mutated ONLY by server RPCs / Edge Functions!)
REVOKE ALL ON TABLE public.wallets, public.wallet_transactions, public.gift_transactions, public.payment_orders, public.payment_events, public.vip_memberships, public.user_rewards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.wallets, public.wallet_transactions, public.gift_transactions, public.payment_orders, public.vip_memberships, public.user_rewards TO authenticated;
GRANT SELECT ON TABLE public.payment_events TO authenticated; -- RLS limits strictly to is_admin()

-- Moderation, notifications, audit logs
REVOKE ALL ON TABLE public.notifications, public.reports, public.admin_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.reports TO authenticated; -- RLS: reporter inserts/reads own; admin reads/updates all
GRANT SELECT ON TABLE public.admin_audit_logs TO authenticated; -- RLS limits strictly to is_admin()

-- -----------------------------------------------------------------------------
-- 7. HARDEN EXISTING RPC EXECUTE PERMISSIONS
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.send_virtual_gift(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_virtual_gift(uuid, uuid, uuid, uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.claim_daily_reward() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_daily_reward() TO authenticated;

REVOKE ALL ON FUNCTION public.credit_verified_payment_order(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_verified_payment_order(uuid, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 8. ENSURE NON-RECURSIVE admin_roles POLICIES (reinforced from 0005)
-- -----------------------------------------------------------------------------
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_roles_select ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_manage ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_insert_super ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_update_super ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_delete_super ON public.admin_roles;

CREATE POLICY admin_roles_select ON public.admin_roles
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY admin_roles_insert_super ON public.admin_roles
  FOR INSERT WITH CHECK (public.is_super_admin());
CREATE POLICY admin_roles_update_super ON public.admin_roles
  FOR UPDATE USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());
CREATE POLICY admin_roles_delete_super ON public.admin_roles
  FOR DELETE USING (public.is_super_admin());
