-- =============================================================================
-- Welcome_game: Real PostgreSQL integration test for migration 0012
-- Verifies anon vs authenticated rooms RLS, room_participants isolation,
-- and private/password room security.
-- Run via: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0012_rooms_rls_anon_pg_test.sql
-- =============================================================================

BEGIN;

CREATE TEMP TABLE _test_0012_ids (
  host_id uuid,
  guest_user_id uuid,
  invited_user_id uuid,
  banned_invited_id uuid,
  pub_room_id uuid,
  pw_room_id uuid,
  priv_room_id uuid
);

DO $$
DECLARE
  v_host uuid := gen_random_uuid();
  v_user uuid := gen_random_uuid();
  v_invited uuid := gen_random_uuid();
  v_banned uuid := gen_random_uuid();
  v_pub_room uuid := gen_random_uuid();
  v_pw_room uuid := gen_random_uuid();
  v_priv_room uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email)
  VALUES
    (v_host, 'host0012@example.com'),
    (v_user, 'user0012@example.com'),
    (v_invited, 'invited0012@example.com'),
    (v_banned, 'banned0012@example.com');

  INSERT INTO public.profiles (id, username, display_name, is_banned)
  VALUES
    (v_host, 'host0012', 'Host 0012', false),
    (v_user, 'user0012', 'User 0012', false),
    (v_invited, 'invited0012', 'Invited 0012', false),
    (v_banned, 'banned0012', 'Banned 0012', true)
  ON CONFLICT (id) DO UPDATE SET is_banned = EXCLUDED.is_banned;

  INSERT INTO public.rooms (id, host_id, title, visibility, password_hash, max_participants)
  VALUES
    (v_pub_room, v_host, 'Public Room 0012', 'public', NULL, 12),
    (v_pw_room, v_host, 'Password Room 0012', 'password', 'Pass1234', 12),
    (v_priv_room, v_host, 'Private Room 0012', 'private', NULL, 12);

  INSERT INTO public.room_invites (room_id, user_id, invited_by)
  VALUES
    (v_priv_room, v_invited, v_host),
    (v_priv_room, v_banned, v_host);

  INSERT INTO _test_0012_ids
  VALUES (v_host, v_user, v_invited, v_banned, v_pub_room, v_pw_room, v_priv_room);
END;
$$;

DO $$
DECLARE
  v_ids RECORD;
  v_count integer;
  v_denied boolean;
BEGIN
  SELECT * INTO v_ids FROM _test_0012_ids LIMIT 1;

  -- 1. Unauthenticated (anon) role:
  --    Querying public.rooms does NOT fail with "permission denied for table room_participants"
  --    and returns 0 rows.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);

  SELECT COUNT(*) INTO v_count
  FROM public.rooms r
  JOIN public.profiles p ON p.id = r.host_id
  WHERE r.id IN (v_ids.pub_room_id, v_ids.pw_room_id, v_ids.priv_room_id);
  ASSERT v_count = 0, 'anon must see 0 rooms without error';

  -- Anon still has NO privilege on room_participants
  v_denied := false;
  BEGIN
    SELECT COUNT(*) INTO v_count FROM public.room_participants;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'anon must be denied SELECT on room_participants';

  -- 2. Authenticated regular user (not invited to private room):
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', v_ids.guest_user_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  SELECT COUNT(*) INTO v_count
  FROM public.rooms
  WHERE id IN (v_ids.pub_room_id, v_ids.pw_room_id);
  ASSERT v_count = 2, 'authenticated user must see public and password rooms';

  SELECT COUNT(*) INTO v_count
  FROM public.rooms
  WHERE id = v_ids.priv_room_id;
  ASSERT v_count = 0, 'uninvited authenticated user must not see private room';

  -- 3. Authenticated invited user: CAN see private room metadata (to render Verify Invite)
  PERFORM set_config('request.jwt.claim.sub', v_ids.invited_user_id::text, true);
  SELECT COUNT(*) INTO v_count
  FROM public.rooms
  WHERE id = v_ids.priv_room_id;
  ASSERT v_count = 1, 'invited user must see private room entry metadata';

  -- 4. Banned user with stale invite: CANNOT see private room
  PERFORM set_config('request.jwt.claim.sub', v_ids.banned_invited_id::text, true);
  SELECT COUNT(*) INTO v_count
  FROM public.rooms
  WHERE id = v_ids.priv_room_id;
  ASSERT v_count = 0, 'banned user must not see private room even with invite';

  -- 5. Host CAN see private room
  PERFORM set_config('request.jwt.claim.sub', v_ids.host_id::text, true);
  SELECT COUNT(*) INTO v_count
  FROM public.rooms
  WHERE id = v_ids.priv_room_id;
  ASSERT v_count = 1, 'host must see own private room';

  RESET ROLE;
  RAISE NOTICE 'ALL 0012 ANON & AUTHENTICATED ROOM RLS ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
