-- =============================================================================
-- Welcome_game: 0010_fix_service_role_room_lookup_and_grants.sql (FINAL)
-- Undeployed migration — safe & non-destructive to deployed 0001-0009.
-- Verified against every adminClient query in admin-actions & livekit-webhook.
-- =============================================================================

GRANT USAGE ON SCHEMA public TO service_role;

-- 1. Manually applied remote permissions (recorded here for migration parity)
GRANT SELECT ON TABLE public.admin_roles TO service_role;
GRANT SELECT (id, host_id, livekit_room_name, status) ON TABLE public.rooms TO service_role;

-- 2. Additional minimal privileges verified against admin-actions & livekit-webhook
GRANT SELECT (visibility) ON TABLE public.rooms TO service_role;
GRANT UPDATE (status, ended_at, participant_count) ON TABLE public.rooms TO service_role;

GRANT SELECT, UPDATE ON TABLE public.room_participants TO service_role;
GRANT SELECT, INSERT ON TABLE public.room_invites TO service_role;
GRANT SELECT ON TABLE public.room_bans TO service_role;
GRANT INSERT ON TABLE public.admin_audit_logs TO service_role;

GRANT SELECT (id, is_banned, suspended_until, global_muted_until),
      UPDATE (is_banned, ban_reason, suspended_until, global_muted_until, admin_notes)
  ON TABLE public.profiles TO service_role;

GRANT UPDATE (status, admin_note, resolved_by, updated_at) ON TABLE public.reports TO service_role;
