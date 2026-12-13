-- =============================================================================
-- Welcome_game: 0008_fix_livekit_realtime_and_seats.sql
-- Safe, non-destructive upgrade on top of 0007:
--   1. Enables Supabase Realtime publication + REPLICA IDENTITY FULL for
--      rooms, room_participants, and room_messages (fixes missing live sync)
--   2. Adds race-safe assign_next_open_seat() for speaker/co-host promotions
--   3. Preserves all existing RLS policies, permissions, users, and data
-- =============================================================================

-- 1. Ensure REPLICA IDENTITY FULL so Realtime filters on UPDATE/DELETE work reliably
ALTER TABLE public.rooms REPLICA IDENTITY FULL;
ALTER TABLE public.room_participants REPLICA IDENTITY FULL;
ALTER TABLE public.room_messages REPLICA IDENTITY FULL;

-- 2. Idempotently add voice room tables to supabase_realtime publication
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'rooms'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.rooms;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'room_participants'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.room_participants;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'room_messages'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.room_messages;
    END IF;
  END IF;
END;
$$;

-- 3. Race-safe helper to assign an open speaker seat (1..12) on promotion
-- Restricted strictly to service_role (called by admin-actions Edge Function)
CREATE OR REPLACE FUNCTION public.assign_next_open_seat(
  p_room_id uuid,
  p_user_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_seat integer;
  v_max integer := 12;
  v_candidate integer;
BEGIN
  SELECT LEAST(GREATEST(COALESCE(max_participants, 12), 2), 12)
  INTO v_max
  FROM public.rooms
  WHERE id = p_room_id
  FOR UPDATE;

  SELECT seat_number INTO v_existing_seat
  FROM public.room_participants
  WHERE room_id = p_room_id AND user_id = p_user_id AND left_at IS NULL;

  IF v_existing_seat IS NOT NULL THEN
    RETURN v_existing_seat;
  END IF;

  SELECT s INTO v_candidate
  FROM generate_series(1, v_max) AS s
  WHERE NOT EXISTS (
    SELECT 1 FROM public.room_participants rp
    WHERE rp.room_id = p_room_id AND rp.left_at IS NULL AND rp.seat_number = s
  )
  ORDER BY s
  LIMIT 1;

  IF v_candidate IS NOT NULL THEN
    UPDATE public.room_participants
    SET seat_number = v_candidate
    WHERE room_id = p_room_id AND user_id = p_user_id AND left_at IS NULL;
  END IF;

  RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_next_open_seat(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_next_open_seat(uuid, uuid) TO service_role;
