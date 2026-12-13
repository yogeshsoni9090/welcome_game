-- =============================================================================
-- Welcome_game: Comprehensive PostgreSQL Security & RLS Integration Tests (0011)
-- Tests actual `authenticated` RLS behavior + SECURITY DEFINER RPCs inside
-- BEGIN ... ROLLBACK so ZERO test rows persist.
-- Run via: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0011_password_room_pg_test.sql
-- =============================================================================

BEGIN;

CREATE TEMP TABLE _test_ids (
  host_id uuid,
  user_id uuid,
  banned_id uuid,
  pub_room_id uuid,
  pw_room_id uuid,
  priv_room_id uuid,
  ended_room_id uuid
);

DO $$
DECLARE
  v_host uuid := gen_random_uuid();
  v_user uuid := gen_random_uuid();
  v_banned uuid := gen_random_uuid();
  v_pub_room uuid := gen_random_uuid();
  v_pw_room uuid := gen_random_uuid();
  v_priv_room uuid := gen_random_uuid();
  v_ended_room uuid := gen_random_uuid();
  v_res jsonb;
  v_part public.room_participants%ROWTYPE;
BEGIN
  INSERT INTO _test_ids VALUES (v_host, v_user, v_banned, v_pub_room, v_pw_room, v_priv_room, v_ended_room);

  INSERT INTO auth.users (id, email, aud, role)
  VALUES
    (v_host, 'rls_host@example.com', 'authenticated', 'authenticated'),
    (v_user, 'rls_user@example.com', 'authenticated', 'authenticated'),
    (v_banned, 'rls_banned@example.com', 'authenticated', 'authenticated');

  UPDATE public.profiles SET is_banned = true WHERE id = v_banned;

  INSERT INTO public.rooms (id, host_id, title, visibility, password_hash, max_participants)
  VALUES
    (v_pub_room, v_host, 'Public Room', 'public', NULL, 12),
    (v_pw_room, v_host, 'Secret Room', 'password', 'SecretPass1', 12),
    (v_priv_room, v_host, 'VIP Private Room', 'private', NULL, 12),
    (v_ended_room, v_host, 'Ended Room', 'public', NULL, 12);

  INSERT INTO public.room_participants (room_id, user_id, role, seat_number, is_self_muted, is_muted, password_verified_at)
  VALUES
    (v_pub_room, v_host, 'host', 1, false, false, now()),
    (v_pw_room, v_host, 'host', 1, false, false, now()),
    (v_priv_room, v_host, 'host', 1, false, false, now()),
    (v_ended_room, v_host, 'host', 1, false, false, now());

  INSERT INTO public.room_messages (room_id, sender_id, kind, content)
  VALUES (v_pw_room, v_host, 'chat', 'Top secret host chat');

  -- Verify ended room rejects admission
  UPDATE public.rooms SET status = 'ended', ended_at = now() WHERE id = v_ended_room;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  ASSERT (public.verify_and_admit_room_participant(v_ended_room, NULL)->>'status')::int = 404,
    'Ended room must reject new admissions';

  -- Verify public -> password -> password_hash-only update -> public -> private transitions
  v_res := public.verify_and_admit_room_participant(v_pub_room, NULL);
  ASSERT (v_res->>'ok')::boolean = true, 'User joins public room';

  PERFORM set_config('request.jwt.claim.sub', '', true);
  v_res := public.promote_or_demote_room_participant(v_pub_room, v_host, v_user, 'co_host');
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->>'seat_number')::int = 2, 'User promoted to co_host seat 2';

  -- Shrinking max_participants below active seat #2 must fail (409)
  v_res := public.update_room_security_settings(v_pub_room, v_host, NULL, NULL, 1);
  ASSERT (v_res->>'status')::int IN (400, 409), 'Cannot shrink capacity below occupied seats';

  -- Kick co_host -> rejoin must reset strictly to unseated listener (no stale co_host!)
  v_res := public.moderate_room_participant(v_pub_room, v_host, v_user, 'kick', true, 'test');
  ASSERT (v_res->>'ok')::boolean = true;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  v_res := public.verify_and_admit_room_participant(v_pub_room, NULL);
  ASSERT (v_res->>'ok')::boolean = true AND v_res->>'role' = 'listener' AND v_res->>'seat_number' IS NULL,
    'Kicked speaker/co_host must rejoin strictly as unseated listener';

  -- Switch public -> password and verify password_hash-only UPDATE fires invalidation trigger!
  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.rooms SET visibility = 'password', password_hash = 'FirstPw1' WHERE id = v_pub_room;
  SELECT * INTO v_part FROM public.room_participants WHERE room_id = v_pub_room AND user_id = v_user;
  ASSERT v_part.password_verified_at IS NULL, 'Switching to password must clear password_verified_at';

  -- Verify co_host who became unverified cannot moderate
  UPDATE public.room_participants SET role = 'co_host', password_verified_at = NULL WHERE room_id = v_pub_room AND user_id = v_user;
  v_res := public.moderate_room_participant(v_pub_room, v_user, v_user, 'mute', true, NULL);
  ASSERT (v_res->>'status')::int = 403, 'Unverified co_host must not retain moderation privileges';

  -- Re-verify user, then test password_hash-only UPDATE trigger (not touching visibility)
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  v_res := public.verify_and_admit_room_participant(v_pub_room, 'FirstPw1');
  ASSERT (v_res->>'ok')::boolean = true;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  UPDATE public.rooms SET password_hash = 'SecondPw2' WHERE id = v_pub_room;
  SELECT * INTO v_part FROM public.room_participants WHERE room_id = v_pub_room AND user_id = v_user;
  ASSERT v_part.password_verified_at IS NULL, 'Password-only UPDATE must fire AFTER UPDATE trigger and clear verification';

  -- Password -> private transition must evict uninvited active user
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  v_res := public.verify_and_admit_room_participant(v_pub_room, 'SecondPw2');
  ASSERT (v_res->>'ok')::boolean = true;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  v_res := public.update_room_security_settings(v_pub_room, v_host, 'private', NULL, NULL);
  ASSERT (v_res->>'ok')::boolean = true;
  SELECT * INTO v_part FROM public.room_participants WHERE room_id = v_pub_room AND user_id = v_user;
  ASSERT v_part.left_at IS NOT NULL, 'Uninvited user must be evicted on transition to private room';

  -- Rate limiting lifecycle: 5 failures -> active 429 cooldown -> expired cooldown reset -> success
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  FOR i IN 1..4 LOOP
    v_res := public.verify_and_admit_room_participant(v_pw_room, 'wrong');
    ASSERT (v_res->>'status')::int = 403;
  END LOOP;
  v_res := public.verify_and_admit_room_participant(v_pw_room, 'wrong');
  ASSERT (v_res->>'status')::int = 429, '5th failed password attempt must return 429';

  -- Active cooldown blocks even the correct password
  v_res := public.verify_and_admit_room_participant(v_pw_room, 'SecretPass1');
  ASSERT (v_res->>'status')::int = 429, 'Active cooldown must reject even correct password';

  -- Expire cooldown -> wrong password gives 403 (reset counter to 1), then correct password succeeds
  UPDATE public.room_password_attempts
  SET locked_until = now() - interval '1 second'
  WHERE room_id = v_pw_room AND user_id = v_user;

  v_res := public.verify_and_admit_room_participant(v_pw_room, 'wrong_again');
  ASSERT (v_res->>'status')::int = 403, 'After expired cooldown, wrong password returns 403 with reset counter';

  v_res := public.verify_and_admit_room_participant(v_pw_room, 'SecretPass1');
  ASSERT (v_res->>'ok')::boolean = true, 'Correct password after expired cooldown succeeds';
END;
$$;

-- Test ACTUAL `authenticated` ROLE RLS & column privileges!
DO $$
DECLARE
  v_ids RECORD;
  v_visible_parts integer;
  v_visible_msgs integer;
  v_denied boolean := false;
BEGIN
  SELECT * INTO v_ids FROM _test_ids LIMIT 1;

  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', v_ids.user_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- 1. Unverified user sees 0 participants/messages in password room
  SELECT COUNT(*) INTO v_visible_parts FROM public.room_participants WHERE room_id = v_ids.priv_room_id;
  SELECT COUNT(*) INTO v_visible_msgs FROM public.room_messages WHERE room_id = v_ids.priv_room_id;
  ASSERT v_visible_parts = 0 AND v_visible_msgs = 0;

  -- 2. Ended room blocks chat INSERT even if user was host
  PERFORM set_config('request.jwt.claim.sub', v_ids.host_id::text, true);
  v_denied := false;
  BEGIN
    INSERT INTO public.room_messages (room_id, sender_id, kind, content)
    VALUES (v_ids.ended_room_id, v_ids.host_id, 'chat', 'Post-end chat');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'Ended room must block live chat writes';

  -- 3. Authenticated host CANNOT directly update visibility, password_hash, or max_participants
  v_denied := false;
  BEGIN
    UPDATE public.rooms SET visibility = 'public' WHERE id = v_ids.pw_room_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'authenticated must not directly update rooms.visibility';

  v_denied := false;
  BEGIN
    UPDATE public.rooms SET password_hash = 'bypass' WHERE id = v_ids.pw_room_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'authenticated must not directly update rooms.password_hash';

  v_denied := false;
  BEGIN
    UPDATE public.rooms SET max_participants = 2 WHERE id = v_ids.pw_room_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'authenticated must not directly update rooms.max_participants';

  -- 4. Authenticated user CANNOT call service_role RPCs
  v_denied := false;
  BEGIN
    PERFORM public.update_room_security_settings(v_ids.pw_room_id, v_ids.host_id, 'public', NULL, NULL);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'authenticated must not execute update_room_security_settings';

  -- 5. Banned user sees 0 room_participants
  PERFORM set_config('request.jwt.claim.sub', v_ids.banned_id::text, true);
  SELECT COUNT(*) INTO v_visible_parts FROM public.room_participants WHERE room_id = v_ids.pub_room_id;
  ASSERT v_visible_parts = 0, 'Banned user must see 0 participants';

  RESET ROLE;
  RAISE NOTICE 'ALL 0011 FINAL SECURITY & RLS ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
