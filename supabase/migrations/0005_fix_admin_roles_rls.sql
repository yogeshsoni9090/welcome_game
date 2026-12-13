-- =============================================================================
-- Welcome_game: 0005_fix_admin_roles_rls.sql
-- Fix infinite recursion in public.admin_roles RLS policies (error 42P17)
-- and harden SECURITY DEFINER helpers with explicit search_path.
-- Safe and non-destructive: preserves all existing users, roles, and data.
-- =============================================================================

-- 1. Harden is_admin() with explicit search_path so it safely bypasses RLS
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

-- 2. Add is_super_admin() with SECURITY DEFINER to eliminate RLS recursion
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

-- 3. Replace recursive admin_roles policies with non-recursive per-command policies
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_roles_select ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_manage ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_insert_super ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_update_super ON public.admin_roles;
DROP POLICY IF EXISTS admin_roles_delete_super ON public.admin_roles;

-- Any authenticated user can read their OWN row (or any row if they are an admin)
CREATE POLICY admin_roles_select ON public.admin_roles
  FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

-- Only existing super_admins can insert/update/delete admin roles
CREATE POLICY admin_roles_insert_super ON public.admin_roles
  FOR INSERT
  WITH CHECK (public.is_super_admin());

CREATE POLICY admin_roles_update_super ON public.admin_roles
  FOR UPDATE
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

CREATE POLICY admin_roles_delete_super ON public.admin_roles
  FOR DELETE
  USING (public.is_super_admin());

-- 4. Grant execute permissions cleanly
REVOKE ALL ON FUNCTION public.is_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin(uuid) TO authenticated, anon, service_role;

REVOKE ALL ON FUNCTION public.is_super_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin(uuid) TO authenticated, service_role;
