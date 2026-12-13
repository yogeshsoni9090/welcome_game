import type { Room } from '@/types/database';

/**
 * Explicit PostgREST foreign-key hints prevent PGRST201 ambiguous-relationship
 * errors caused by multiple schema paths between `rooms` and `profiles`
 * (host_id, room_participants, room_messages, room_bans, room_invites,
 * room_password_attempts, and reports).
 *
 * Never include `password_hash` in client select lists.
 */
export const ROOM_WITH_HOST_SELECT =
  'id, host_id, title, description, announcement, category, visibility, max_participants, status, livekit_room_name, theme, is_trending, participant_count, created_at, host:profiles!rooms_host_id_fkey(id, username, display_name, avatar_url, vip_level)';

export const ROOM_PARTICIPANTS_SELECT =
  'id, room_id, user_id, role, seat_number, is_muted, is_hand_raised, joined_at, profile:profiles!room_participants_user_id_fkey(id, username, display_name, avatar_url, vip_level)';

export const ROOM_MESSAGES_SELECT =
  'id, room_id, sender_id, kind, content, created_at, sender:profiles!room_messages_sender_id_fkey(id, username, display_name, avatar_url, vip_level)';

export interface VoiceConnectGuardInput {
  userId: string | null | undefined;
  room: Pick<Room, 'id' | 'status'> | null;
  roomLoading: boolean;
  roomLoadError: string | null;
  requiresRoomEntryGate: boolean;
}

export interface VoiceConnectGuardResult {
  allowed: boolean;
  title?: string;
  reason?: string;
}

/**
 * Fail-closed client gate ensuring LiveKit connection cannot start when room
 * metadata failed to load, is still loading, has ended, or requires entry
 * verification. Backend Edge Functions independently enforce all authorization.
 */
export function canConnectToVoiceRoom(input: VoiceConnectGuardInput): VoiceConnectGuardResult {
  if (!input.userId) {
    return {
      allowed: false,
      title: 'Sign in required',
      reason: 'Sign in to join live WebRTC voice chat.',
    };
  }

  if (input.roomLoading || input.roomLoadError || !input.room) {
    return {
      allowed: false,
      title: 'Room Unavailable',
      reason:
        input.roomLoadError ||
        'Room metadata could not be verified. Voice connection is blocked until room authorization loads cleanly.',
    };
  }

  if (input.room.status !== 'live') {
    return {
      allowed: false,
      title: 'Room Ended',
      reason: 'This room has ended and can no longer accept voice connections.',
    };
  }

  if (input.requiresRoomEntryGate) {
    return {
      allowed: false,
      title: 'Access Required',
      reason: 'Unlock or verify access to this protected room before connecting to LiveKit.',
    };
  }

  return { allowed: true };
}

export type DiscoveryAccessState = 'loading' | 'unconfigured' | 'requires_auth' | 'ready';

/**
 * Gates room/player discovery queries until auth state is resolved and an
 * authenticated session exists. Prevents unauthenticated guest requests from
 * hitting authenticated-only database policies or tables.
 */
export function getDiscoveryAccessState(input: {
  isSupabaseConfigured: boolean;
  authLoading: boolean;
  userId: string | null | undefined;
}): DiscoveryAccessState {
  if (!input.isSupabaseConfigured) return 'unconfigured';
  if (input.authLoading) return 'loading';
  if (!input.userId) return 'requires_auth';
  return 'ready';
}
