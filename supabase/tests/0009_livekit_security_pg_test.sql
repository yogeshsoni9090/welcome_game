-- =============================================================================
-- Welcome_game: Real PostgreSQL Integration Test Suite for Migration 0009
-- Run inside any Supabase/PostgreSQL database with migrations 0001-0009 applied:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/0009_livekit_security_pg_test.sql
-- Everything executes inside BEGIN ... ROLLBACK so ZERO test data persists.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_admin_id uuid := gen_random_uuid();
  v_host_id uuid := gen_random_uuid();
  v_listener_id uuid := gen_random_uuid();
  v_room_id uuid := gen_random_uuid();
  v_res jsonb;
  v_part public.room_participants%ROWTYPE;
BEGIN
  -- Provision test auth users (triggers handle_new_user)
  INSERT INTO auth.users (id, email, aud, role)
  VALUES
    (v_admin_id, 'pgtest_admin@example.com', 'authenticated', 'authenticated'),
    (v_host_id, 'pgtest_host@example.com', 'authenticated', 'authenticated'),
    (v_listener_id, 'pgtest_listener@example.com', 'authenticated', 'authenticated');

  INSERT INTO public.admin_roles (user_id, role) VALUES (v_admin_id, 'super_admin');

  INSERT INTO public.rooms (id, host_id, title, visibility, max_participants)
  VALUES (v_room_id, v_host_id, 'PG Integration Test Room', 'public', 12);

  INSERT INTO public.room_participants (room_id, user_id, role, seat_number, is_self_muted, is_muted)
  VALUES
    (v_room_id, v_host_id, 'host', 1, false, false),
    (v_room_id, v_listener_id, 'listener', NULL, true, true);

  -- 1. Reject NULL actor/target/role across ALL RPCs
  v_res := public.promote_or_demote_room_participant(v_room_id, NULL, v_listener_id, 'speaker');
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'NULL actor must fail closed';

  v_res := public.promote_or_demote_room_participant(v_room_id, v_host_id, v_listener_id, NULL);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'NULL role must fail closed';

  v_res := public.moderate_room_participant(v_room_id, NULL, v_listener_id, 'mute', true, NULL);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'NULL moderation actor must fail closed';

  v_res := public.transfer_room_host(v_room_id, v_host_id, NULL);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'NULL transfer target must fail closed';

  -- 2. Moderator mute preserved across promotion & demotion, and promoted speaker starts self-muted
  v_res := public.moderate_room_participant(v_room_id, v_host_id, v_listener_id, 'mute', true, 'test mute');
  ASSERT (v_res->>'ok')::boolean = true, 'Host mute should succeed';

  v_res := public.promote_or_demote_room_participant(v_room_id, v_host_id, v_listener_id, 'speaker');
  ASSERT (v_res->>'ok')::boolean = true, 'Promotion should succeed';
  ASSERT (v_res->>'seat_number')::int = 2, 'Promoted listener must receive seat #2';
  ASSERT (v_res->>'is_self_muted')::boolean = true, 'Promoted speaker must start self-muted';
  ASSERT (v_res->>'is_mod_muted')::boolean = true, 'Moderator mute must be preserved on promotion';
  ASSERT (v_res->>'can_publish')::boolean = false, 'Mod-muted promoted speaker must not get can_publish';

  v_res := public.promote_or_demote_room_participant(v_room_id, v_host_id, v_listener_id, 'listener');
  ASSERT (v_res->>'ok')::boolean = true AND (v_res->>'seat_number') IS NULL, 'Demotion must clear seat';
  SELECT * INTO v_part FROM public.room_participants WHERE room_id = v_room_id AND user_id = v_listener_id;
  ASSERT v_part.is_mod_muted = true, 'Moderator mute must be preserved on demotion';

  -- 3. Host cannot kick/block/mute themselves or a platform admin
  v_res := public.moderate_room_participant(v_room_id, v_host_id, v_host_id, 'kick', true, NULL);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'Cannot kick current host';

  v_res := public.moderate_room_participant(v_room_id, v_host_id, v_admin_id, 'mute', true, NULL);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 403, 'Host cannot mute platform admin';

  -- 4. Reject ownership transfer to current host
  v_res := public.transfer_room_host(v_room_id, v_host_id, v_host_id);
  ASSERT (v_res->>'ok')::boolean = false AND (v_res->>'status')::int = 400, 'Self-transfer must fail';

  -- 5. Ownership transfer to unseated mod-muted listener allocates valid unique seat & preserves mute
  v_res := public.transfer_room_host(v_room_id, v_host_id, v_listener_id);
  ASSERT (v_res->>'ok')::boolean = true, 'Ownership transfer should succeed';
  ASSERT (v_res->>'new_host_seat')::int = 2, 'New host must be assigned valid unique seat';
  ASSERT (v_res->>'new_host_can_publish')::boolean = false, 'New host mod-mute must be preserved';

  RAISE NOTICE 'ALL 0009 POSTGRESQL SECURITY ASSERTIONS PASSED';
END;
$$;

ROLLBACK;
