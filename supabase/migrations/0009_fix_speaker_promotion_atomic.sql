-- =============================================================================
-- Welcome_game: 0009_fix_speaker_promotion_atomic.sql (FINAL AUDITED VERSION)
-- Not yet deployed remotely — safe & non-destructive to deployed 0001-0008.
-- Compatible with 0001-0008 role CHECK ('host','co_host','speaker','listener')
-- and seat_number CHECK (1..12).
-- Fixes:
--   1. Duplicate seat cleanup prioritizes host > co_host > speaker, reassigns open
--      seats, and preserves role/seat invariants before adding partial unique index
--   2. Rejects NULL room/actor/target IDs & NULL/invalid roles explicitly (fail closed)
--   3. Preserves is_mod_muted & global mute across promotion, demotion, & ownership transfer
--   4. Keeps newly promoted speakers self-muted (is_self_muted = true) until explicit unmute
--   5. Blocks kick/block/mute against current room host & non-admin moderation of admins
--   6. Rejects ownership transfer to current host & ensures new host gets a unique seat
-- =============================================================================

-- 1. Reconcile any duplicate active seats while preserving host/speaker invariants
DO $$
DECLARE
  v_dup RECORD;
  v_max integer;
  v_new_seat integer;
BEGIN
  FOR v_dup IN
    WITH ranked AS (
      SELECT
        rp.id,
        rp.room_id,
        rp.role,
        ROW_NUMBER() OVER (
          PARTITION BY rp.room_id, rp.seat_number
          ORDER BY
            CASE rp.role
              WHEN 'host' THEN 0
              WHEN 'co_host' THEN 1
              WHEN 'speaker' THEN 2
              ELSE 3
            END,
            rp.joined_at ASC,
            rp.id ASC
        ) AS rn
      FROM public.room_participants rp
      WHERE rp.seat_number IS NOT NULL AND rp.left_at IS NULL
    )
    SELECT id, room_id, role FROM ranked WHERE rn > 1
  LOOP
    -- Temporarily clear conflicting seat so reallocation never hits a conflict
    UPDATE public.room_participants SET seat_number = NULL WHERE id = v_dup.id;

    IF v_dup.role IN ('host', 'co_host', 'speaker') THEN
      SELECT LEAST(GREATEST(COALESCE(max_participants, 12), 2), 12)
      INTO v_max
      FROM public.rooms
      WHERE id = v_dup.room_id;

      SELECT s INTO v_new_seat
      FROM generate_series(1, COALESCE(v_max, 12)) AS s
      WHERE NOT EXISTS (
        SELECT 1 FROM public.room_participants x
        WHERE x.room_id = v_dup.room_id AND x.left_at IS NULL AND x.seat_number = s
      )
      ORDER BY s
      LIMIT 1;

      IF v_new_seat IS NOT NULL THEN
        UPDATE public.room_participants SET seat_number = v_new_seat WHERE id = v_dup.id;
      ELSIF v_dup.role = 'host' THEN
        -- Host invariant: if all seats are occupied, free the highest non-host seat for the host
        SELECT rp.seat_number INTO v_new_seat
        FROM public.room_participants rp
        WHERE rp.room_id = v_dup.room_id
          AND rp.left_at IS NULL
          AND rp.seat_number IS NOT NULL
          AND rp.role <> 'host'
        ORDER BY rp.seat_number DESC
        LIMIT 1;

        IF v_new_seat IS NOT NULL THEN
          UPDATE public.room_participants
          SET role = 'listener', seat_number = NULL, is_self_muted = true, is_muted = true
          WHERE room_id = v_dup.room_id AND left_at IS NULL AND seat_number = v_new_seat;

          UPDATE public.room_participants SET seat_number = v_new_seat WHERE id = v_dup.id;
        END IF;
      ELSE
        -- No open seat left on full stage: demote overflow non-host cleanly to listener
        UPDATE public.room_participants
        SET role = 'listener', seat_number = NULL, is_self_muted = true, is_muted = true
        WHERE id = v_dup.id;
      END IF;
    END IF;
  END LOOP;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_room_seat_unique
  ON public.room_participants(room_id, seat_number)
  WHERE seat_number IS NOT NULL AND left_at IS NULL;

-- 2. Atomic, TOCTOU-safe speaker/co-host promotion & demotion RPC
CREATE OR REPLACE FUNCTION public.promote_or_demote_room_participant(
  p_room_id uuid,
  p_actor_id uuid,
  p_target_user_id uuid,
  p_next_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.rooms%ROWTYPE;
  v_part public.room_participants%ROWTYPE;
  v_global_muted timestamptz;
  v_is_globally_muted boolean := false;
  v_is_mod_muted boolean := false;
  v_can_publish boolean := false;
  v_max_seats integer := 12;
  v_seat integer := NULL;
BEGIN
  IF p_room_id IS NULL OR p_actor_id IS NULL OR p_target_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Room, actor, and target IDs are required.');
  END IF;

  IF p_next_role IS NULL OR p_next_role NOT IN ('co_host', 'speaker', 'listener') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid or NULL target role.');
  END IF;

  -- Lock the room row first (consistent lock ordering across all seat operations)
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or ended.');
  END IF;

  -- Re-verify host or admin authorization INSIDE the lock (fail closed)
  IF NOT COALESCE(public.is_admin(p_actor_id), false) AND v_room.host_id <> p_actor_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Forbidden: only the current room host or an admin can change speaker roles.');
  END IF;

  IF p_target_user_id = v_room.host_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Cannot change the room host role directly. Use ownership transfer instead.');
  END IF;

  SELECT * INTO v_part
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = p_target_user_id AND left_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Participant is not currently active in this room.');
  END IF;

  -- Preserve existing moderator-imposed mute restriction across BOTH promotion & demotion
  v_is_mod_muted := COALESCE(v_part.is_mod_muted, false);

  IF p_next_role IN ('speaker', 'co_host') THEN
    SELECT global_muted_until INTO v_global_muted
    FROM public.profiles
    WHERE id = p_target_user_id;

    v_is_globally_muted := (v_global_muted IS NOT NULL AND v_global_muted > now());
    v_max_seats := LEAST(GREATEST(COALESCE(v_room.max_participants, 12), 2), 12);

    v_seat := v_part.seat_number;
    IF v_seat IS NULL THEN
      SELECT s INTO v_seat
      FROM generate_series(1, v_max_seats) AS s
      WHERE NOT EXISTS (
        SELECT 1 FROM public.room_participants rp
        WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number = s
      )
      ORDER BY s
      LIMIT 1;
    END IF;

    IF v_seat IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'error', format('All %s speaker seats are currently occupied.', v_max_seats));
    END IF;

    -- Keep newly promoted speakers self-muted until explicit unmute; preserve mod & global mute
    v_can_publish := (NOT v_is_globally_muted) AND (NOT v_is_mod_muted);

    UPDATE public.room_participants
    SET role = p_next_role,
        seat_number = v_seat,
        is_mod_muted = v_is_mod_muted,
        is_self_muted = true,
        is_muted = true
    WHERE id = v_part.id;

    RETURN jsonb_build_object(
      'ok', true,
      'role', p_next_role,
      'seat_number', v_seat,
      'is_mod_muted', v_is_mod_muted,
      'is_self_muted', true,
      'is_muted', true,
      'is_globally_muted', v_is_globally_muted,
      'can_publish', v_can_publish
    );
  ELSE
    SELECT global_muted_until INTO v_global_muted
    FROM public.profiles
    WHERE id = p_target_user_id;
    v_is_globally_muted := (v_global_muted IS NOT NULL AND v_global_muted > now());

    UPDATE public.room_participants
    SET role = 'listener',
        seat_number = NULL,
        is_mod_muted = v_is_mod_muted,
        is_self_muted = true,
        is_muted = true
    WHERE id = v_part.id;

    RETURN jsonb_build_object(
      'ok', true,
      'role', 'listener',
      'seat_number', NULL,
      'is_mod_muted', v_is_mod_muted,
      'is_self_muted', true,
      'is_muted', true,
      'is_globally_muted', v_is_globally_muted,
      'can_publish', false
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.promote_or_demote_room_participant(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_or_demote_room_participant(uuid, uuid, uuid, text) TO service_role;

-- 3. Lock-consistent Kick / Room-Ban / Mute RPC (fail closed, host & admin protected)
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
    v_is_cohost := (FOUND AND v_actor_part.role = 'co_host');
  END IF;

  IF NOT v_is_admin AND NOT v_is_host AND NOT v_is_cohost THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Forbidden: insufficient room moderation permissions.');
  END IF;

  -- Never allow kick, block, or room-mute against the current room host (keeps rooms.host_id consistent)
  IF p_target_user_id = v_room.host_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Cannot kick, block, or mute the current room host. Transfer ownership or close the room instead.');
  END IF;

  -- Never allow non-admins (hosts or co-hosts) to moderate platform administrators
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
    SET left_at = now(), seat_number = NULL
    WHERE room_id = p_room_id AND user_id = p_target_user_id AND left_at IS NULL;

    SELECT COUNT(*) INTO v_count
    FROM public.room_participants
    WHERE room_id = p_room_id AND left_at IS NULL;

    UPDATE public.rooms SET participant_count = v_count WHERE id = p_room_id;

    RETURN jsonb_build_object('ok', true, 'livekit_room_name', v_room.livekit_room_name, 'participant_count', v_count);
  END IF;

  -- Mute / Unmute action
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

-- 4. Lock-consistent ownership transfer RPC (guarantees valid seat + preserves mute state)
CREATE OR REPLACE FUNCTION public.transfer_room_host(
  p_room_id uuid,
  p_actor_id uuid,
  p_new_host_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.rooms%ROWTYPE;
  v_new_host_part public.room_participants%ROWTYPE;
  v_old_host_part public.room_participants%ROWTYPE;
  v_max_seats integer := 12;
  v_new_host_seat integer := NULL;
  v_old_host_seat integer := NULL;
  v_new_global_muted timestamptz;
  v_old_global_muted timestamptz;
  v_new_mod_muted boolean := false;
  v_old_mod_muted boolean := false;
  v_new_can_publish boolean := false;
  v_old_can_publish boolean := false;
  v_old_host_id uuid;
BEGIN
  IF p_room_id IS NULL OR p_actor_id IS NULL OR p_new_host_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Room, actor, and new host IDs are required.');
  END IF;

  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'live' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Voice room not found or ended.');
  END IF;

  IF NOT COALESCE(public.is_admin(p_actor_id), false) AND v_room.host_id <> p_actor_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'Forbidden: only the host or an admin can transfer ownership.');
  END IF;

  IF p_new_host_id = v_room.host_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Target user is already the current room host.');
  END IF;

  v_old_host_id := v_room.host_id;
  v_max_seats := LEAST(GREATEST(COALESCE(v_room.max_participants, 12), 2), 12);

  SELECT * INTO v_new_host_part
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = p_new_host_id AND left_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'New host must be an active participant in the room.');
  END IF;

  SELECT * INTO v_old_host_part
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = v_old_host_id AND left_at IS NULL
  FOR UPDATE;

  -- Preserve moderator and global mute restrictions for BOTH participants
  v_new_mod_muted := COALESCE(v_new_host_part.is_mod_muted, false);
  v_old_mod_muted := COALESCE(v_old_host_part.is_mod_muted, false);

  SELECT global_muted_until INTO v_new_global_muted FROM public.profiles WHERE id = p_new_host_id;
  SELECT global_muted_until INTO v_old_global_muted FROM public.profiles WHERE id = v_old_host_id;

  v_new_can_publish := (NOT v_new_mod_muted) AND NOT (v_new_global_muted IS NOT NULL AND v_new_global_muted > now());
  v_old_can_publish := (NOT v_old_mod_muted) AND NOT (v_old_global_muted IS NOT NULL AND v_old_global_muted > now());

  -- Assign a valid unique speaker seat to the new host
  v_new_host_seat := v_new_host_part.seat_number;
  IF v_new_host_seat IS NULL THEN
    SELECT s INTO v_new_host_seat
    FROM generate_series(1, v_max_seats) AS s
    WHERE NOT EXISTS (
      SELECT 1 FROM public.room_participants rp
      WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number = s
    )
    ORDER BY s
    LIMIT 1;
  END IF;

  -- If stage was completely full and new host was a listener, transfer the outgoing host's seat cleanly
  IF v_new_host_seat IS NULL AND v_old_host_part.id IS NOT NULL AND v_old_host_part.seat_number IS NOT NULL THEN
    v_new_host_seat := v_old_host_part.seat_number;
    UPDATE public.room_participants
    SET seat_number = NULL, role = 'listener', is_self_muted = true, is_muted = true
    WHERE id = v_old_host_part.id;
    v_old_can_publish := false;
  ELSIF v_old_host_part.id IS NOT NULL THEN
    -- Ensure old host keeps a valid unique seat as co_host (or demote if unseated)
    v_old_host_seat := v_old_host_part.seat_number;
    IF v_old_host_seat IS NULL THEN
      SELECT s INTO v_old_host_seat
      FROM generate_series(1, v_max_seats) AS s
      WHERE s <> COALESCE(v_new_host_seat, -1)
        AND NOT EXISTS (
          SELECT 1 FROM public.room_participants rp
          WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number = s
        )
      ORDER BY s
      LIMIT 1;
    END IF;

    IF v_old_host_seat IS NOT NULL THEN
      UPDATE public.room_participants
      SET role = 'co_host',
          seat_number = v_old_host_seat,
          is_mod_muted = v_old_mod_muted,
          is_muted = v_old_mod_muted OR is_self_muted OR NOT v_old_can_publish
      WHERE id = v_old_host_part.id;
    ELSE
      UPDATE public.room_participants
      SET role = 'listener',
          seat_number = NULL,
          is_mod_muted = v_old_mod_muted,
          is_self_muted = true,
          is_muted = true
      WHERE id = v_old_host_part.id;
      v_old_can_publish := false;
    END IF;
  END IF;

  -- Guarantee a conflict-free seat for the new host even if every seat is occupied
  IF v_new_host_seat IS NULL THEN
    SELECT rp.seat_number INTO v_new_host_seat
    FROM public.room_participants rp
    WHERE rp.room_id = p_room_id
      AND rp.left_at IS NULL
      AND rp.seat_number IS NOT NULL
      AND rp.user_id <> p_new_host_id
    ORDER BY rp.seat_number DESC
    LIMIT 1;

    IF v_new_host_seat IS NOT NULL THEN
      UPDATE public.room_participants
      SET role = 'listener', seat_number = NULL, is_self_muted = true, is_muted = true
      WHERE room_id = p_room_id AND left_at IS NULL AND seat_number = v_new_host_seat;
    ELSE
      v_new_host_seat := 1;
    END IF;
  END IF;

  UPDATE public.rooms SET host_id = p_new_host_id WHERE id = p_room_id;

  UPDATE public.room_participants
  SET role = 'host',
      seat_number = v_new_host_seat,
      is_mod_muted = v_new_mod_muted,
      is_muted = v_new_mod_muted OR is_self_muted OR NOT v_new_can_publish
  WHERE id = v_new_host_part.id;

  RETURN jsonb_build_object(
    'ok', true,
    'livekit_room_name', v_room.livekit_room_name,
    'new_host_id', p_new_host_id,
    'old_host_id', v_old_host_id,
    'new_host_seat', v_new_host_seat,
    'new_host_can_publish', v_new_can_publish,
    'old_host_can_publish', v_old_can_publish
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transfer_room_host(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_room_host(uuid, uuid, uuid) TO service_role;
