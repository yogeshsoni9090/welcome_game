-- =============================================================================
-- Welcome_game: 0011_fix_password_room_admission.sql (FINAL TARGETED CORRECTION)
-- Undeployed migration — safe & non-destructive to deployed 0001-0009.
-- Fixes:
--   1. Removes direct client UPDATE on rooms.visibility, password_hash, max_participants
--      and routes changes through update_room_security_settings() (service_role only)
--   2. Fixes AFTER UPDATE trigger to fire on all password/visibility transitions
--      (including public->private, password->private, and password_hash updates)
--   3. Enforces ended-room admission & live-chat write blocks + private invite check
--   4. Verifies active room admission in moderation RPCs (blocks unverified co_hosts)
--   5. Fixes rate-limit cooldown reset without relying on mutable FOUND state
--   6. Validates seats against capacity & returns displaced user_id for LiveKit sync
--   7. Enforces strict REVOKE / GRANT on all RPCs & new tables
-- =============================================================================

-- 1. Track password rotation and per-session verification timestamps
ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS password_updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.room_participants
  ADD COLUMN IF NOT EXISTS password_verified_at timestamptz;

-- Grant service_role read access to rooms.password_updated_at & livekit_webhook_events
GRANT SELECT (password_updated_at) ON TABLE public.rooms TO service_role;
GRANT SELECT, INSERT ON TABLE public.livekit_webhook_events TO service_role;

-- Remove direct authenticated UPDATE on visibility, password_hash, max_participants
-- (post-creation security/capacity changes must go through backend update_room_security_settings)
REVOKE INSERT, UPDATE, DELETE ON TABLE public.rooms FROM PUBLIC, anon, authenticated;
GRANT INSERT (
  host_id, title, description, announcement, category, visibility,
  password_hash, max_participants, theme
) ON TABLE public.rooms TO authenticated;
GRANT UPDATE (
  title, description, announcement, category, theme
) ON TABLE public.rooms TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.room_participants FROM PUBLIC, anon, authenticated;

-- 2. Rate-limiting table for failed room password attempts (server-only)
CREATE TABLE IF NOT EXISTS public.room_password_attempts (
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  PRIMARY KEY (room_id, user_id)
);

ALTER TABLE public.room_password_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.room_password_attempts FROM PUBLIC, anon, authenticated;

-- 3. Password hashing + transition invalidation triggers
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
      NEW.password_updated_at := now();
    ELSIF TG_OP = 'INSERT' OR OLD.visibility IS DISTINCT FROM 'password' OR NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
      NEW.password_updated_at := now();
    END IF;
  ELSE
    NEW.password_hash := NULL;
    IF TG_OP = 'UPDATE' AND OLD.visibility IS DISTINCT FROM NEW.visibility THEN
      NEW.password_updated_at := now();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.invalidate_room_verifications_on_password_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  -- Fires on ANY visibility or password_hash/password_updated_at change
  IF NEW.visibility = 'password' AND (
    OLD.visibility IS DISTINCT FROM 'password'
    OR OLD.password_hash IS DISTINCT FROM NEW.password_hash
    OR OLD.password_updated_at IS DISTINCT FROM NEW.password_updated_at
  ) THEN
    UPDATE public.room_participants
    SET password_verified_at = NULL
    WHERE room_id = NEW.id
      AND user_id <> NEW.host_id
      AND left_at IS NULL;
  ELSIF NEW.visibility = 'private' AND OLD.visibility IS DISTINCT FROM 'private' THEN
    -- Public/password -> private: evict all uninvited non-host active participants
    UPDATE public.room_participants rp
    SET left_at = now(), seat_number = NULL, password_verified_at = NULL
    WHERE rp.room_id = NEW.id
      AND rp.user_id <> NEW.host_id
      AND rp.left_at IS NULL
      AND NOT COALESCE(public.is_admin(rp.user_id), false)
      AND NOT EXISTS (
        SELECT 1 FROM public.room_invites ri
        WHERE ri.room_id = NEW.id AND ri.user_id = rp.user_id
      );

    SELECT COUNT(*) INTO v_count
    FROM public.room_participants
    WHERE room_id = NEW.id AND left_at IS NULL;

    UPDATE public.rooms SET participant_count = v_count WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

-- Use AFTER UPDATE ON public.rooms (not OF specific columns) so BEFORE-trigger mutations always fire it
DROP TRIGGER IF EXISTS trg_invalidate_room_verifications ON public.rooms;
CREATE TRIGGER trg_invalidate_room_verifications
  AFTER UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_room_verifications_on_password_change();

-- 4. Trusted backend RPC for changing room visibility, password, or max_participants
CREATE OR REPLACE FUNCTION public.update_room_security_settings(
  p_room_id uuid,
  p_actor_id uuid,
  p_visibility text DEFAULT NULL,
  p_password text DEFAULT NULL,
  p_max_participants integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_room public.rooms%ROWTYPE;
  v_next_vis text;
  v_next_max integer;
  v_active_count integer := 0;
  v_max_occupied_seat integer := 0;
  v_evict_ids uuid[] := ARRAY[]::uuid[];
  v_new_hash text;
BEGIN
  IF p_room_id IS NULL OR p_actor_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'roomId and actorId are required.');
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or ended.');
  END IF;

  IF NOT COALESCE(public.is_admin(p_actor_id), false) AND v_room.host_id <> p_actor_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Forbidden: only the room host or an admin can change room security settings.');
  END IF;

  v_next_vis := COALESCE(p_visibility, v_room.visibility);
  IF v_next_vis NOT IN ('public', 'private', 'password') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid room visibility.');
  END IF;

  v_next_max := COALESCE(p_max_participants, v_room.max_participants);
  IF v_next_max < 2 OR v_next_max > 12 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'max_participants must be between 2 and 12.');
  END IF;

  SELECT COUNT(*), COALESCE(MAX(seat_number), 0)
  INTO v_active_count, v_max_occupied_seat
  FROM public.room_participants
  WHERE room_id = p_room_id AND left_at IS NULL;

  IF v_next_max < GREATEST(v_active_count, v_max_occupied_seat) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'error', format('Cannot lower room capacity below current active seats/participants (%s).', GREATEST(v_active_count, v_max_occupied_seat))
    );
  END IF;

  IF v_next_vis = 'password' THEN
    IF p_password IS NULL OR btrim(p_password) = '' THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'A non-empty password is required for password-protected rooms.');
    END IF;
    v_new_hash := extensions.crypt(p_password, extensions.gen_salt('bf'));

    SELECT COALESCE(array_agg(rp.user_id), ARRAY[]::uuid[]) INTO v_evict_ids
    FROM public.room_participants rp
    WHERE rp.room_id = p_room_id
      AND rp.left_at IS NULL
      AND rp.user_id <> v_room.host_id
      AND NOT COALESCE(public.is_admin(rp.user_id), false);

    -- Mark unverified participants as left so they must re-enter & re-verify password
    UPDATE public.room_participants
    SET left_at = now(), seat_number = NULL, password_verified_at = NULL
    WHERE room_id = p_room_id
      AND left_at IS NULL
      AND user_id <> v_room.host_id
      AND NOT COALESCE(public.is_admin(user_id), false);

    UPDATE public.rooms
    SET visibility = 'password',
        password_hash = v_new_hash,
        password_updated_at = now(),
        max_participants = v_next_max,
        participant_count = (SELECT COUNT(*) FROM public.room_participants WHERE room_id = p_room_id AND left_at IS NULL)
    WHERE id = p_room_id;
  ELSIF v_next_vis = 'private' THEN
    SELECT COALESCE(array_agg(rp.user_id), ARRAY[]::uuid[]) INTO v_evict_ids
    FROM public.room_participants rp
    WHERE rp.room_id = p_room_id
      AND rp.left_at IS NULL
      AND rp.user_id <> v_room.host_id
      AND NOT COALESCE(public.is_admin(rp.user_id), false)
      AND NOT EXISTS (
        SELECT 1 FROM public.room_invites ri WHERE ri.room_id = p_room_id AND ri.user_id = rp.user_id
      );

    UPDATE public.rooms
    SET visibility = 'private',
        password_hash = NULL,
        password_updated_at = now(),
        max_participants = v_next_max
    WHERE id = p_room_id;
  ELSE
    UPDATE public.rooms
    SET visibility = 'public',
        password_hash = NULL,
        max_participants = v_next_max
    WHERE id = p_room_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'livekit_room_name', v_room.livekit_room_name,
    'visibility', v_next_vis,
    'max_participants', v_next_max,
    'evict_user_ids', to_jsonb(v_evict_ids)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_room_security_settings(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_room_security_settings(uuid, uuid, text, text, integer) TO service_role;

-- 5. Non-recursive admission & live-write RLS helpers (auth.uid() only!)
DROP FUNCTION IF EXISTS public.is_admitted_to_room(uuid, uuid);

CREATE OR REPLACE FUNCTION public.is_admitted_to_room(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.rooms r ON r.id = p_room_id
    WHERE p.id = auth.uid()
      AND NOT p.is_banned
      AND (p.suspended_until IS NULL OR p.suspended_until <= now())
      AND (
        COALESCE(public.is_admin(auth.uid()), false)
        OR (
          NOT EXISTS (
            SELECT 1 FROM public.room_bans rb
            WHERE rb.room_id = r.id AND rb.user_id = auth.uid()
          )
          AND (
            r.host_id = auth.uid()
            OR r.visibility = 'public'
            OR (
              r.visibility = 'private'
              AND EXISTS (
                SELECT 1 FROM public.room_invites ri
                WHERE ri.room_id = r.id AND ri.user_id = auth.uid()
              )
              AND EXISTS (
                SELECT 1 FROM public.room_participants rp
                WHERE rp.room_id = r.id AND rp.user_id = auth.uid() AND rp.left_at IS NULL
              )
            )
            OR (
              r.visibility = 'password'
              AND EXISTS (
                SELECT 1
                FROM public.room_participants rp
                WHERE rp.room_id = r.id
                  AND rp.user_id = auth.uid()
                  AND rp.left_at IS NULL
                  AND rp.password_verified_at IS NOT NULL
                  AND rp.password_verified_at >= COALESCE(r.password_updated_at, '-infinity'::timestamptz)
              )
            )
          )
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.is_admitted_to_room(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admitted_to_room(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_post_room_message(p_room_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT public.is_admitted_to_room(p_room_id)
    AND EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = p_room_id AND r.status = 'live');
$$;

REVOKE ALL ON FUNCTION public.can_post_room_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_post_room_message(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS room_participants_select ON public.room_participants;
CREATE POLICY room_participants_select ON public.room_participants
  FOR SELECT
  USING (auth.uid() IS NOT NULL AND public.is_admitted_to_room(room_id));

DROP POLICY IF EXISTS room_messages_select ON public.room_messages;
CREATE POLICY room_messages_select ON public.room_messages
  FOR SELECT
  USING (auth.uid() IS NOT NULL AND public.is_admitted_to_room(room_id));

DROP POLICY IF EXISTS room_messages_insert ON public.room_messages;
CREATE POLICY room_messages_insert ON public.room_messages
  FOR INSERT
  WITH CHECK (auth.uid() = sender_id AND public.can_post_room_message(room_id));

-- 6. Hardened verify_and_admit_room_participant()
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
  v_has_existing boolean := false;
  v_attempt public.room_password_attempts%ROWTYPE;
  v_has_attempt boolean := false;
  v_is_admin boolean := false;
  v_is_globally_muted boolean := false;
  v_is_invited boolean := false;
  v_needs_password boolean := false;
  v_verified_at timestamptz := NULL;
  v_active_count integer := 0;
  v_max_allowed integer := 12;
  v_role text := 'listener';
  v_seat integer := NULL;
  v_displaced_user_id uuid := NULL;
  v_is_mod_muted boolean := false;
  v_is_self_muted boolean := true;
  v_effective_muted boolean := true;
  v_pass_ok boolean := false;
  v_next_failures integer := 0;
  v_window_start timestamptz := now();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'error', 'Authentication required.');
  END IF;

  IF p_room_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'roomId is required.');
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
  v_is_admin := COALESCE(public.is_admin(v_uid), false);

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or has ended.');
  END IF;

  IF NOT v_is_admin AND EXISTS (
    SELECT 1 FROM public.room_bans WHERE room_id = p_room_id AND user_id = v_uid
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'You are blocked from rejoining this voice room.');
  END IF;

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
  WHERE room_id = p_room_id AND user_id = v_uid
  FOR UPDATE;
  v_has_existing := FOUND;

  IF v_room.visibility = 'password' AND NOT v_is_admin AND v_room.host_id <> v_uid THEN
    IF v_room.password_hash IS NULL OR btrim(v_room.password_hash) = '' OR v_room.password_hash NOT LIKE '$2%' THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'password_misconfigured', 'error', 'Room password is not securely configured.');
    END IF;

    v_needs_password := (
      NOT v_has_existing
      OR v_existing.left_at IS NOT NULL
      OR v_existing.password_verified_at IS NULL
      OR v_existing.password_verified_at < COALESCE(v_room.password_updated_at, '-infinity'::timestamptz)
    );

    IF v_needs_password THEN
      SELECT * INTO v_attempt
      FROM public.room_password_attempts
      WHERE room_id = p_room_id AND user_id = v_uid
      FOR UPDATE;
      v_has_attempt := FOUND;

      -- Check active cooldown first
      IF v_has_attempt AND v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > now() THEN
        RETURN jsonb_build_object(
          'ok', false,
          'status', 429,
          'code', 'rate_limited',
          'error', 'Too many incorrect password attempts. Please wait 5 minutes before trying again.'
        );
      END IF;

      -- Explicitly reset expired cooldown state (no reliance on mutable FOUND)
      IF v_has_attempt AND v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until <= now() THEN
        DELETE FROM public.room_password_attempts WHERE room_id = p_room_id AND user_id = v_uid;
        v_has_attempt := false;
      END IF;

      IF p_password IS NULL OR btrim(p_password) = '' THEN
        RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'password_required', 'error', 'This room requires a password to join.');
      END IF;

      v_pass_ok := COALESCE(v_room.password_hash = extensions.crypt(p_password, v_room.password_hash), false);
      IF NOT COALESCE(v_pass_ok, false) THEN
        IF NOT v_has_attempt OR v_attempt.window_started_at < now() - interval '15 minutes' THEN
          v_next_failures := 1;
          v_window_start := now();
        ELSE
          v_next_failures := v_attempt.failed_count + 1;
          v_window_start := v_attempt.window_started_at;
        END IF;

        INSERT INTO public.room_password_attempts (room_id, user_id, failed_count, window_started_at, locked_until)
        VALUES (
          p_room_id,
          v_uid,
          v_next_failures,
          v_window_start,
          CASE WHEN v_next_failures >= 5 THEN now() + interval '5 minutes' ELSE NULL END
        )
        ON CONFLICT (room_id, user_id) DO UPDATE
          SET failed_count = EXCLUDED.failed_count,
              window_started_at = EXCLUDED.window_started_at,
              locked_until = EXCLUDED.locked_until;

        RETURN jsonb_build_object(
          'ok', false,
          'status', CASE WHEN v_next_failures >= 5 THEN 429 ELSE 403 END,
          'code', CASE WHEN v_next_failures >= 5 THEN 'rate_limited' ELSE 'invalid_password' END,
          'error', CASE
            WHEN v_next_failures >= 5 THEN 'Too many incorrect password attempts. Locked for 5 minutes.'
            ELSE 'Incorrect room password.'
          END
        );
      END IF;

      DELETE FROM public.room_password_attempts WHERE room_id = p_room_id AND user_id = v_uid;
      v_verified_at := now();
    ELSE
      v_verified_at := v_existing.password_verified_at;
    END IF;
  ELSE
    v_verified_at := now();
  END IF;

  v_max_allowed := LEAST(GREATEST(COALESCE(v_room.max_participants, 12), 2), 12);

  SELECT COUNT(*) INTO v_active_count
  FROM public.room_participants
  WHERE room_id = p_room_id AND left_at IS NULL AND user_id <> v_uid;

  IF v_active_count >= v_max_allowed THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', format('Room is full (%s/%s participants).', v_active_count, v_max_allowed));
  END IF;

  v_is_mod_muted := CASE WHEN v_has_existing THEN COALESCE(v_existing.is_mod_muted, false) ELSE false END;

  IF v_room.host_id = v_uid THEN
    v_role := 'host';
    v_is_self_muted := CASE WHEN v_has_existing THEN COALESCE(v_existing.is_self_muted, false) ELSE false END;

    -- Validate existing seat against current room capacity v_max_allowed
    v_seat := CASE
      WHEN v_has_existing AND v_existing.left_at IS NULL AND v_existing.seat_number BETWEEN 1 AND v_max_allowed
      THEN v_existing.seat_number
      ELSE NULL
    END;

    IF v_seat IS NULL THEN
      SELECT s INTO v_seat
      FROM generate_series(1, v_max_allowed) AS s
      WHERE NOT EXISTS (
        SELECT 1 FROM public.room_participants rp
        WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number = s AND rp.user_id <> v_uid
      )
      ORDER BY s
      LIMIT 1;
    END IF;

    IF v_seat IS NULL THEN
      SELECT rp.seat_number, rp.user_id INTO v_seat, v_displaced_user_id
      FROM public.room_participants rp
      WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number IS NOT NULL AND rp.user_id <> v_uid
      ORDER BY rp.seat_number DESC
      LIMIT 1;

      IF v_seat IS NOT NULL THEN
        UPDATE public.room_participants
        SET role = 'listener', seat_number = NULL, is_self_muted = true, is_muted = true
        WHERE room_id = p_room_id AND left_at IS NULL AND user_id = v_displaced_user_id;
      ELSE
        v_seat := 1;
      END IF;
    END IF;
  ELSIF v_has_existing
    AND v_existing.left_at IS NULL
    AND (v_room.visibility <> 'password' OR (v_existing.password_verified_at IS NOT NULL AND v_existing.password_verified_at >= COALESCE(v_room.password_updated_at, '-infinity'::timestamptz)))
    AND v_existing.role IN ('co_host', 'speaker')
    AND v_existing.seat_number BETWEEN 1 AND v_max_allowed
  THEN
    -- Only verified, active speakers within capacity retain speaker/co_host role & seat
    v_role := v_existing.role;
    v_seat := v_existing.seat_number;
    v_is_self_muted := COALESCE(v_existing.is_self_muted, true);
  ELSE
    v_role := 'listener';
    v_seat := NULL;
    v_is_self_muted := true;
  END IF;

  v_effective_muted := v_is_globally_muted OR v_is_mod_muted OR v_is_self_muted;

  INSERT INTO public.room_participants (
    room_id, user_id, role, seat_number, is_mod_muted, is_self_muted, is_muted, password_verified_at, joined_at, left_at
  )
  VALUES (
    p_room_id, v_uid, v_role, v_seat, v_is_mod_muted, v_is_self_muted, v_effective_muted, v_verified_at, now(), NULL
  )
  ON CONFLICT (room_id, user_id) DO UPDATE
    SET role = v_role,
        seat_number = v_seat,
        is_mod_muted = v_is_mod_muted,
        is_self_muted = v_is_self_muted,
        is_muted = v_effective_muted,
        password_verified_at = v_verified_at,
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
    'seat_number', v_seat,
    'displaced_user_id', v_displaced_user_id,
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

-- 7. Leave RPC (auth.uid() only)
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
  SET left_at = now(), seat_number = NULL, password_verified_at = NULL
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

-- 8. Disconnect reconciliation RPC (service_role only)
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
    UPDATE public.room_participants
    SET left_at = now(), seat_number = NULL, password_verified_at = NULL
    WHERE room_id = v_room_id AND left_at IS NULL;

    UPDATE public.rooms SET participant_count = 0, status = 'ended', ended_at = now()
    WHERE id = v_room_id;
    RETURN;
  END IF;

  IF p_user_id IS NOT NULL THEN
    UPDATE public.room_participants
    SET left_at = now(), seat_number = NULL, password_verified_at = NULL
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

-- 9. Room moderation RPC (service_role only, verifies current admission & verification state!)
CREATE OR REPLACE FUNCTION public.moderate_room_participant(
  p_room_id uuid,
  p_actor_id uuid,
  p_target_user_id uuid,
  p_action text,
  p_is_muted boolean DEFAULT true,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.rooms%ROWTYPE;
  v_actor_part public.room_participants%ROWTYPE;
  v_target_part public.room_participants%ROWTYPE;
  v_is_admin boolean := false;
  v_is_host boolean := false;
  v_is_cohost boolean := false;
  v_actor_verified boolean := false;
  v_target_is_admin boolean := false;
  v_global_muted timestamptz;
  v_globally_muted boolean := false;
  v_effective_muted boolean := true;
  v_count integer := 0;
BEGIN
  IF p_room_id IS NULL OR p_actor_id IS NULL OR p_target_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Room, actor, and target IDs are required.');
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('kick', 'block', 'mute') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid moderation action.');
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or ended.');
  END IF;

  v_is_admin := COALESCE(public.is_admin(p_actor_id), false);
  v_is_host := (v_room.host_id = p_actor_id);

  IF NOT v_is_admin AND NOT v_is_host THEN
    SELECT * INTO v_actor_part
    FROM public.room_participants
    WHERE room_id = p_room_id AND user_id = p_actor_id AND left_at IS NULL
    FOR UPDATE;

    IF FOUND AND v_actor_part.role = 'co_host' THEN
      v_actor_verified := (
        NOT EXISTS (SELECT 1 FROM public.room_bans rb WHERE rb.room_id = p_room_id AND rb.user_id = p_actor_id)
        AND (
          v_room.visibility = 'public'
          OR (
            v_room.visibility = 'private'
            AND EXISTS (SELECT 1 FROM public.room_invites ri WHERE ri.room_id = p_room_id AND ri.user_id = p_actor_id)
          )
          OR (
            v_room.visibility = 'password'
            AND v_actor_part.password_verified_at IS NOT NULL
            AND v_actor_part.password_verified_at >= COALESCE(v_room.password_updated_at, '-infinity'::timestamptz)
          )
        )
      );
      v_is_cohost := v_actor_verified;
    END IF;
  END IF;

  IF NOT v_is_admin AND NOT v_is_host AND NOT v_is_cohost THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Forbidden: insufficient or unverified room moderation permissions.');
  END IF;

  IF p_target_user_id = v_room.host_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Cannot kick, block, or mute the current room host. Transfer ownership or close the room instead.');
  END IF;

  v_target_is_admin := COALESCE(public.is_admin(p_target_user_id), false);
  IF NOT v_is_admin AND v_target_is_admin THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Only a platform administrator can moderate another administrator.');
  END IF;

  IF p_action = 'block' THEN
    INSERT INTO public.room_bans (room_id, user_id, banned_by, reason)
    VALUES (p_room_id, p_target_user_id, p_actor_id, COALESCE(p_reason, 'Blocked from room'))
    ON CONFLICT (room_id, user_id) DO UPDATE
      SET banned_by = EXCLUDED.banned_by,
          reason = EXCLUDED.reason,
          created_at = now();
  END IF;

  IF p_action IN ('kick', 'block') THEN
    UPDATE public.room_participants
    SET left_at = now(), seat_number = NULL, password_verified_at = NULL
    WHERE room_id = p_room_id AND user_id = p_target_user_id AND left_at IS NULL;

    SELECT COUNT(*) INTO v_count
    FROM public.room_participants
    WHERE room_id = p_room_id AND left_at IS NULL;

    UPDATE public.rooms SET participant_count = v_count WHERE id = p_room_id;

    RETURN jsonb_build_object('ok', true, 'livekit_room_name', v_room.livekit_room_name, 'participant_count', v_count);
  END IF;

  SELECT * INTO v_target_part
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = p_target_user_id AND left_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Target participant is not active in this room.');
  END IF;

  SELECT global_muted_until INTO v_global_muted FROM public.profiles WHERE id = p_target_user_id;
  v_globally_muted := (v_global_muted IS NOT NULL AND v_global_muted > now());
  v_effective_muted := v_globally_muted OR COALESCE(p_is_muted, true);

  UPDATE public.room_participants
  SET is_mod_muted = COALESCE(p_is_muted, true),
      is_muted = v_effective_muted OR is_self_muted
  WHERE id = v_target_part.id;

  RETURN jsonb_build_object(
    'ok', true,
    'livekit_room_name', v_room.livekit_room_name,
    'is_mod_muted', COALESCE(p_is_muted, true),
    'can_publish', (NOT v_effective_muted) AND v_target_part.role IN ('host', 'co_host', 'speaker')
  );
END;
$$;

REVOKE ALL ON FUNCTION public.moderate_room_participant(uuid, uuid, uuid, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_room_participant(uuid, uuid, uuid, text, boolean, text) TO service_role;
