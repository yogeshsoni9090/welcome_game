-- =============================================================================
-- Welcome_game: 0012_fix_rooms_rls_anon_access.sql
-- Fix "permission denied for table room_participants" when anon queries rooms,
-- without granting anonymous users access to room_participants or private rooms.
-- Preserves password-protected, private, voice chat, and moderation security.
-- =============================================================================

-- 1. Explicitly ensure anon has zero privileges on room participation/moderation tables
REVOKE ALL ON TABLE public.room_participants FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.room_messages FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.room_bans FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.room_invites FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.room_password_attempts FROM PUBLIC, anon;

-- 2. Non-recursive SECURITY DEFINER helper for authenticated private room metadata visibility
-- Checks active admission (via 0011 is_admitted_to_room) OR a valid non-banned/non-suspended invite,
-- so invited users can load the private room entry gate ("Verify Invite") without exposing
-- private rooms to uninvited users or causing RLS recursion with public.room_invites.
CREATE OR REPLACE FUNCTION public.can_access_private_room_metadata(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_admitted_to_room(p_room_id)
    OR EXISTS (
      SELECT 1
      FROM public.profiles p
      JOIN public.room_invites ri ON ri.room_id = p_room_id AND ri.user_id = p.id
      WHERE p.id = auth.uid()
        AND NOT p.is_banned
        AND (p.suspended_until IS NULL OR p.suspended_until <= now())
        AND NOT EXISTS (
          SELECT 1 FROM public.room_bans rb
          WHERE rb.room_id = p_room_id AND rb.user_id = auth.uid()
        )
    )
  );
$$;

REVOKE ALL ON FUNCTION public.can_access_private_room_metadata(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_private_room_metadata(uuid) TO authenticated, service_role;

-- 3. Replace rooms_select (from 0002) which applied to PUBLIC/anon and directly queried
--    public.room_participants (revoked from anon in 0006/0007), causing:
--    ERROR 42501: permission denied for table room_participants
DROP POLICY IF EXISTS rooms_select ON public.rooms;
DROP POLICY IF EXISTS rooms_select_anon ON public.rooms;
DROP POLICY IF EXISTS rooms_select_authenticated ON public.rooms;

-- Anonymous users never trigger room_participants privilege checks and receive 0 room rows
CREATE POLICY rooms_select_anon ON public.rooms
  FOR SELECT
  TO anon
  USING (false);

-- Authenticated users can view public/password rooms, rooms they host, admin view,
-- or private rooms where they are admitted or validly invited (never banned/suspended)
CREATE POLICY rooms_select_authenticated ON public.rooms
  FOR SELECT
  TO authenticated
  USING (
    visibility IN ('public', 'password')
    OR host_id = auth.uid()
    OR COALESCE(public.is_admin(), false)
    OR public.can_access_private_room_metadata(id)
  );
