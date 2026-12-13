import { describe, expect, it } from 'vitest';
import {
  ROOM_MESSAGES_SELECT,
  ROOM_PARTICIPANTS_SELECT,
  ROOM_WITH_HOST_SELECT,
  canConnectToVoiceRoom,
  getDiscoveryAccessState,
} from './room-queries';

describe('Room & profile explicit PostgREST relationship hints', () => {
  it('uses explicit rooms_host_id_fkey relationship to avoid PGRST201 ambiguity', () => {
    expect(ROOM_WITH_HOST_SELECT).toContain('host:profiles!rooms_host_id_fkey(');
    expect(ROOM_WITH_HOST_SELECT).not.toContain('host:profiles(');
    expect(ROOM_WITH_HOST_SELECT).not.toContain('password_hash');
  });

  it('uses explicit foreign-key hints for room_participants and room_messages profile joins', () => {
    expect(ROOM_PARTICIPANTS_SELECT).toContain('profile:profiles!room_participants_user_id_fkey(');
    expect(ROOM_MESSAGES_SELECT).toContain('sender:profiles!room_messages_sender_id_fkey(');
  });
});

describe('Fail-closed VoiceRoomPage LiveKit connection guard', () => {
  const liveRoom = { id: 'room-1', status: 'live' as const };

  it('blocks LiveKit connection when room metadata failed to load', () => {
    const res = canConnectToVoiceRoom({
      userId: 'user-1',
      room: null,
      roomLoading: false,
      roomLoadError:
        "Failed to load room: Could not embed because more than one relationship was found for 'rooms' and 'profiles'",
      requiresRoomEntryGate: false,
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toContain('Failed to load room');
  });

  it('blocks LiveKit connection while room metadata is loading or missing', () => {
    expect(
      canConnectToVoiceRoom({
        userId: 'user-1',
        room: null,
        roomLoading: true,
        roomLoadError: null,
        requiresRoomEntryGate: false,
      }).allowed,
    ).toBe(false);

    expect(
      canConnectToVoiceRoom({
        userId: 'user-1',
        room: null,
        roomLoading: false,
        roomLoadError: null,
        requiresRoomEntryGate: false,
      }).allowed,
    ).toBe(false);
  });

  it('blocks LiveKit connection when room has ended or entry gate is still active', () => {
    expect(
      canConnectToVoiceRoom({
        userId: 'user-1',
        room: { id: 'room-1', status: 'ended' },
        roomLoading: false,
        roomLoadError: null,
        requiresRoomEntryGate: false,
      }).allowed,
    ).toBe(false);

    expect(
      canConnectToVoiceRoom({
        userId: 'user-1',
        room: liveRoom,
        roomLoading: false,
        roomLoadError: null,
        requiresRoomEntryGate: true,
      }).allowed,
    ).toBe(false);
  });

  it('allows LiveKit connection only when authenticated, room is loaded live, and entry gate is satisfied', () => {
    expect(
      canConnectToVoiceRoom({
        userId: 'user-1',
        room: liveRoom,
        roomLoading: false,
        roomLoadError: null,
        requiresRoomEntryGate: false,
      }),
    ).toEqual({ allowed: true });
  });
});

describe('Room discovery authentication gating (HomePage & DiscoverPage)', () => {
  it('returns unconfigured when Supabase env vars are missing', () => {
    expect(
      getDiscoveryAccessState({
        isSupabaseConfigured: false,
        authLoading: false,
        userId: null,
      }),
    ).toBe('unconfigured');
  });

  it('waits in loading state while initial session lookup is in progress', () => {
    expect(
      getDiscoveryAccessState({
        isSupabaseConfigured: true,
        authLoading: true,
        userId: null,
      }),
    ).toBe('loading');
  });

  it('requires authentication for logged-out guests instead of querying rooms', () => {
    expect(
      getDiscoveryAccessState({
        isSupabaseConfigured: true,
        authLoading: false,
        userId: null,
      }),
    ).toBe('requires_auth');
  });

  it('allows room queries when backend is configured and user is authenticated', () => {
    expect(
      getDiscoveryAccessState({
        isSupabaseConfigured: true,
        authLoading: false,
        userId: 'user-123',
      }),
    ).toBe('ready');
  });
});
