-- =============================================================================
-- Welcome_game: 0007_fix_livekit_room_security.sql (FINAL HARDENED VERSION)
-- Not yet deployed remotely — safe & non-destructive to existing data.
-- Fixes:
--   1. Generates livekit_room_name exclusively on the server (no client INSERT)
--   2. Enforces host_id = auth.uid() on room creation (RLS + BEFORE INSERT trigger)
--   3. Separates is_mod_muted (moderator-imposed) from is_self_muted
--   4. Revokes direct client INSERT/UPDATE/DELETE on room_participants
--   5. Protects server-managed rooms columns (participant_count, livekit_room_name, host_id)
--   6. Creates room_invites + livekit_webhook_events (dedup + delayed disconnect protection)
--   7. Schema-qualifies extensions.crypt() / extensions.gen_salt(), fails closed on NULL/empty passwords
--   8. Consistent FOR UPDATE room row locking in admission, leave, and reconciliation RPCs
-- =============================================================================

-- 1. Ensure pgcrypto is installed in `extensions` schema
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 2. Separate moderator mute from self-mute on room_participants
ALTER TABLE public.room_participants
  ADD COLUMN IF NOT EXISTS is_mod_muted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_self_muted boolean NOT NULL DEFAULT true;

-- 3. Ensure unique index on livekit_room_name
CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_livekit_room_name ON public.rooms(livekit_room_name);

-- 4. LiveKit webhook event deduplication table (prevents webhook replay)
CREATE TABLE IF NOT EXISTS public.livekit_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  room_name text,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.livekit_webhook_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.livekit_webhook_events FROM PUBLIC, anon, authenticated;

-- 5. Trusted Private Room Invitations Table
CREATE TABLE IF NOT EXISTS public.room_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(room_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_room_invites_room_user ON public.room_invites(room_id, user_id);
ALTER TABLE public.room_invites ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.room_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.room_invites TO authenticated;

DROP POLICY IF EXISTS room_invites_select ON public.room_invites;
CREATE POLICY room_invites_select ON public.room_invites FOR SELECT USING (
  auth.uid() = user_id
  OR public.is_admin()
  OR EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid())
);

DROP POLICY IF EXISTS room_invites_manage ON public.room_invites;
CREATE POLICY room_invites_manage ON public.room_invites FOR INSERT WITH CHECK (
  public.is_admin()
  OR EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid())
);

DROP POLICY IF EXISTS room_invites_delete ON public.room_invites;
CREATE POLICY room_invites_delete ON public.room_invites FOR DELETE USING (
  auth.uid() = user_id
  OR public.is_admin()
  OR EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid())
);

-- 6. Lock down direct client writes on room_participants (eliminates role/admission/mute bypass)
REVOKE ALL ON TABLE public.room_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.room_participants TO authenticated;

DROP POLICY IF EXISTS room_participants_insert ON public.room_participants;
DROP POLICY IF EXISTS room_participants_update ON public.room_participants;

-- 7. Lock down server-managed columns on public.rooms
-- Note: livekit_room_name is REMOVED from client INSERT; generated solely on server!
REVOKE INSERT, UPDATE, DELETE ON TABLE public.rooms FROM PUBLIC, anon, authenticated;
GRANT INSERT (
  host_id, title, description, announcement, category, visibility,
  password_hash, max_participants, theme
) ON TABLE public.rooms TO authenticated;

GRANT UPDATE (
  title, description, announcement, category, visibility,
  password_hash, max_participants, theme
) ON TABLE public.rooms TO authenticated;

DROP POLICY IF EXISTS rooms_insert_host ON public.rooms;
CREATE POLICY rooms_insert_host ON public.rooms
  FOR INSERT
  WITH CHECK (auth.uid() = host_id);

-- Enforce host_id = auth.uid() and generate unique server-side livekit_room_name
CREATE OR REPLACE FUNCTION public.init_room_defaults_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.host_id := auth.uid();
  END IF;
  NEW.participant_count := 0;
  NEW.is_trending := false;
  NEW.status := 'live';
  NEW.max_participants := LEAST(GREATEST(COALESCE(NEW.max_participants, 12), 2), 12);
  -- Always generated server-side; ignores any client value
  NEW.livekit_room_name := 'wg_' || encode(extensions.gen_random_bytes(12), 'hex');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_init_room_defaults ON public.rooms;
CREATE TRIGGER trg_init_room_defaults
  BEFORE INSERT ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.init_room_defaults_trigger();

-- 8. Password hashing trigger: REJECT empty/NULL passwords on password-protected rooms!
CREATE OR REPLACE FUNCTION public.hash_room_password_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NEW.visibility = 'password' THEN
    IF NEW.password_hash IS NULL OR btrim(NEW.password_hash) = '' THEN
      RAISE EXCEPTION 'Password-protected rooms require a non-empty password.' USING ERRCODE = '22023';
    END IF;
    IF NEW.password_hash NOT LIKE '$2%' THEN
      NEW.password_hash := extensions.crypt(NEW.password_hash, extensions.gen_salt('bf'));
    END IF;
  ELSE
    NEW.password_hash := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hash_room_password ON public.rooms;
CREATE TRIGGER trg_hash_room_password
  BEFORE INSERT OR UPDATE OF password_hash, visibility ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.hash_room_password_trigger();

-- Migrate any existing plaintext passwords in public.rooms to bcrypt
DO $$
BEGIN
  UPDATE public.rooms
  SET password_hash = extensions.crypt(password_hash, extensions.gen_salt('bf'))
  WHERE visibility = 'password'
    AND password_hash IS NOT NULL
    AND btrim(password_hash) <> ''
    AND password_hash NOT LIKE '$2%';
END;
$$;

-- 9. RACE-SAFE ATOMIC ADMISSION RPC (consistent FOR UPDATE lock on public.rooms)
CREATE OR REPLACE FUNCTION public.verify_and_admit_room_participant(
  p_room_id uuid,
  p_password text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_room public.rooms%ROWTYPE;
  v_existing public.room_participants%ROWTYPE;
  v_is_admin boolean := false;
  v_is_globally_muted boolean := false;
  v_is_invited boolean := false;
  v_active_count integer := 0;
  v_max_allowed integer := 12;
  v_role text := 'listener';
  v_seat integer := NULL;
  v_is_mod_muted boolean := false;
  v_is_self_muted boolean := true;
  v_effective_muted boolean := true;
  v_pass_ok boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'User profile not found.');
  END IF;

  IF v_profile.is_banned THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Your account is permanently banned.');
  END IF;

  IF v_profile.suspended_until IS NOT NULL AND v_profile.suspended_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 403,
      'error', format('Your account is temporarily suspended until %s.', v_profile.suspended_until)
    );
  END IF;

  v_is_globally_muted := (v_profile.global_muted_until IS NOT NULL AND v_profile.global_muted_until > now());
  v_is_admin := public.is_admin(v_uid);

  -- Consistent room row lock
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or has ended.');
  END IF;

  -- Check room-specific ban
  IF NOT v_is_admin AND EXISTS (
    SELECT 1 FROM public.room_bans WHERE room_id = p_room_id AND user_id = v_uid
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'You are blocked from rejoining this voice room.');
  END IF;

  -- Check private room trusted invitation
  IF v_room.visibility = 'private' AND NOT v_is_admin AND v_room.host_id <> v_uid THEN
    SELECT EXISTS (
      SELECT 1 FROM public.room_invites WHERE room_id = p_room_id AND user_id = v_uid
    ) INTO v_is_invited;

    IF NOT COALESCE(v_is_invited, false) THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'This is a private room. A host invitation is required.');
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = v_uid;

  -- Check password-protected room (FAIL CLOSED on NULL/empty/non-bcrypt hash)
  IF v_room.visibility = 'password' AND NOT v_is_admin AND v_room.host_id <> v_uid THEN
    IF v_room.password_hash IS NULL OR btrim(v_room.password_hash) = '' OR v_room.password_hash NOT LIKE '$2%' THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'password_misconfigured', 'error', 'Room password is not securely configured.');
    END IF;

    IF v_existing.id IS NULL OR v_existing.left_at IS NOT NULL THEN
      IF p_password IS NULL OR btrim(p_password) = '' THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'password_required', 'error', 'This room requires a password to join.');
      END IF;

      v_pass_ok := COALESCE(v_room.password_hash = extensions.crypt(p_password, v_room.password_hash), false);
      IF NOT COALESCE(v_pass_ok, false) THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'invalid_password', 'error', 'Incorrect room password.');
      END IF;
    END IF;
  END IF;

  v_max_allowed := LEAST(GREATEST(COALESCE(v_room.max_participants, 12), 2), 12);

  -- Count active participants INSIDE the row lock
  SELECT COUNT(*) INTO v_active_count
  FROM public.room_participants
  WHERE room_id = p_room_id AND left_at IS NULL AND user_id <> v_uid;

  IF v_active_count >= v_max_allowed THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', format('Room is full (%s/%s participants).', v_active_count, v_max_allowed));
  END IF;

  -- Strictly server-determined role + preserved moderator mute state
  v_is_mod_muted := COALESCE(v_existing.is_mod_muted, false);

  IF v_room.host_id = v_uid THEN
    v_role := 'host';
    v_seat := COALESCE(v_existing.seat_number, 1);
    v_is_self_muted := COALESCE(v_existing.is_self_muted, false);
  ELSIF v_existing.id IS NOT NULL AND v_existing.role IN ('co_host', 'speaker') THEN
    v_role := v_existing.role;
    v_seat := v_existing.seat_number;
    v_is_self_muted := COALESCE(v_existing.is_self_muted, true);
  ELSE
    v_role := 'listener';
    v_seat := v_existing.seat_number;
    v_is_self_muted := true;
  END IF;

  v_effective_muted := v_is_globally_muted OR v_is_mod_muted OR v_is_self_muted;

  INSERT INTO public.room_participants (
    room_id, user_id, role, seat_number, is_mod_muted, is_self_muted, is_muted, joined_at, left_at
  )
  VALUES (
    p_room_id, v_uid, v_role, v_seat, v_is_mod_muted, v_is_self_muted, v_effective_muted, now(), NULL
  )
  ON CONFLICT (room_id, user_id) DO UPDATE
    SET role = v_role,
        is_mod_muted = v_is_mod_muted,
        is_self_muted = v_is_self_muted,
        is_muted = v_effective_muted,
        left_at = NULL,
        joined_at = now();

  UPDATE public.rooms
  SET participant_count = (
    SELECT COUNT(*) FROM public.room_participants WHERE room_id = p_room_id AND left_at IS NULL
  )
  WHERE id = p_room_id;

  RETURN jsonb_build_object(
    'ok', true,
    'livekit_room_name', v_room.livekit_room_name,
    'max_participants', v_max_allowed,
    'role', v_role,
    'is_mod_muted', v_is_mod_muted,
    'is_self_muted', v_is_self_muted,
    'is_muted', v_effective_muted,
    'is_globally_muted', v_is_globally_muted,
    'display_name', COALESCE(NULLIF(v_profile.display_name, ''), v_profile.username)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_and_admit_room_participant(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_and_admit_room_participant(uuid, text) TO authenticated;

-- 10. RACE-SAFE LEAVE ROOM RPC (consistent FOR UPDATE lock on public.rooms)
CREATE OR REPLACE FUNCTION public.leave_voice_room(p_room_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
  END IF;

  PERFORM 1 FROM public.rooms WHERE id = p_room_id FOR UPDATE;

  UPDATE public.room_participants
  SET left_at = now(), seat_number = NULL
  WHERE room_id = p_room_id AND user_id = v_uid AND left_at IS NULL;

  SELECT COUNT(*) INTO v_count
  FROM public.room_participants
  WHERE room_id = p_room_id AND left_at IS NULL;

  UPDATE public.rooms SET participant_count = v_count WHERE id = p_room_id;

  RETURN jsonb_build_object('ok', true, 'participant_count', v_count);
END;
$$;

REVOKE ALL ON FUNCTION public.leave_voice_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_voice_room(uuid) TO authenticated;

-- 11. SELF MUTE/UNMUTE RPC (NEVER allows overriding moderator mute or global mute)
CREATE OR REPLACE FUNCTION public.toggle_my_room_mute(
  p_room_id uuid,
  p_is_muted boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_part public.room_participants%ROWTYPE;
  v_global_muted timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
  END IF;

  SELECT global_muted_until INTO v_global_muted FROM public.profiles WHERE id = v_uid;
  IF NOT p_is_muted AND v_global_muted IS NOT NULL AND v_global_muted > now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You are globally muted by an administrator.');
  END IF;

  SELECT * INTO v_part
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = v_uid AND left_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Active room participation not found.');
  END IF;

  IF NOT p_is_muted AND v_part.is_mod_muted THEN
    RETURN jsonb_build_object('ok', false, 'error', 'You were muted by a room moderator and cannot unmute yourself.');
  END IF;

  IF NOT p_is_muted AND v_part.role NOT IN ('host', 'co_host', 'speaker') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Only hosts, co-hosts, and speakers can unmute.');
  END IF;

  UPDATE public.room_participants
  SET is_self_muted = p_is_muted,
      is_muted = (v_part.is_mod_muted OR p_is_muted)
  WHERE id = v_part.id;

  RETURN jsonb_build_object('ok', true, 'is_muted', (v_part.is_mod_muted OR p_is_muted), 'is_self_muted', p_is_muted);
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_my_room_mute(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_my_room_mute(uuid, boolean) TO authenticated;

-- 12. SERVER-SIDE WEBHOOK RECONCILIATION (delayed-disconnect safe + replay safe)
CREATE OR REPLACE FUNCTION public.reconcile_livekit_disconnect(
  p_livekit_room_name text,
  p_user_id uuid DEFAULT NULL,
  p_room_finished boolean DEFAULT false,
  p_event_timestamp timestamptz DEFAULT now()
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room_id uuid;
  v_count integer := 0;
BEGIN
  SELECT id INTO v_room_id FROM public.rooms WHERE livekit_room_name = p_livekit_room_name FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  IF p_room_finished THEN
    UPDATE public.room_participants SET left_at = now(), seat_number = NULL
    WHERE room_id = v_room_id AND left_at IS NULL;
    UPDATE public.rooms SET participant_count = 0, status = 'ended', ended_at = now()
    WHERE id = v_room_id;
    RETURN;
  END IF;

  -- Protect against delayed/out-of-order disconnect webhooks:
  -- only mark left if the participant did not rejoin AFTER this event timestamp.
  IF p_user_id IS NOT NULL THEN
    UPDATE public.room_participants
    SET left_at = now(), seat_number = NULL
    WHERE room_id = v_room_id
      AND user_id = p_user_id
      AND left_at IS NULL
      AND joined_at <= p_event_timestamp + interval '5 seconds';
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.room_participants WHERE room_id = v_room_id AND left_at IS NULL;
  UPDATE public.rooms SET participant_count = v_count WHERE id = v_room_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_livekit_disconnect(text, uuid, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_livekit_disconnect(text, uuid, boolean, timestamptz) TO service_role;
