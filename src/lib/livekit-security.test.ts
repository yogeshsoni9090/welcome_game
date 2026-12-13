import { describe, it, expect } from 'vitest';
import {
  allocateNextSpeakerSeat,
  canModerateRoomAction,
  canSelfUnmute,
  evaluateOwnershipTransfer,
  evaluateRoomAdmission,
  evaluateSpeakerPromotion,
  shouldApplyDelayedDisconnect,
  type AdmissionContext,
} from './livekit-security';

/**
 * NOTE ON TEST SCOPE:
 * These Vitest suites are unit/policy-logic tests with mocked inputs verifying
 * the TypeScript admission, mute-separation, moderation, and disconnect logic.
 * Live PostgreSQL triggers, pgcrypto bcrypt, FOR UPDATE locks, and LiveKit Twirp
 * API calls must be integration-tested against the deployed Supabase + LiveKit Cloud project.
 */

const baseCtx: AdmissionContext = {
  isAuthenticated: true,
  dbError: false,
  isBanned: false,
  isSuspended: false,
  isGloballyMuted: false,
  isModMuted: false,
  isSelfMuted: false,
  isRoomBlocked: false,
  isAdmin: false,
  isHost: false,
  isPrivateInvited: false,
  isExistingParticipant: false,
  visibility: 'public',
  storedPasswordHash: null,
  suppliedPassword: null,
  passwordMatches: false,
  activeParticipantCount: 4,
  maxParticipants: 12,
  role: 'listener',
};

describe('LiveKit room admission & security rules (Unit / Mocked Policy Tests)', () => {
  it('rejects unauthenticated requests with 401', () => {
    const res = evaluateRoomAdmission({ ...baseCtx, isAuthenticated: false });
    expect(res.allowed).toBe(false);
    expect(res.status).toBe(401);
  });

  it('fails closed on database query errors with 500', () => {
    const res = evaluateRoomAdmission({ ...baseCtx, dbError: true });
    expect(res.allowed).toBe(false);
    expect(res.status).toBe(500);
    expect(res.canPublish).toBe(false);
  });

  it('blocks permanently banned, suspended, and room-blocked users', () => {
    expect(evaluateRoomAdmission({ ...baseCtx, isBanned: true }).status).toBe(403);
    expect(evaluateRoomAdmission({ ...baseCtx, isSuspended: true }).status).toBe(403);
    expect(evaluateRoomAdmission({ ...baseCtx, isRoomBlocked: true }).status).toBe(403);
  });

  it('requires trusted room_invites for private rooms (ignores forged participant record)', () => {
    const forgedParticipant = evaluateRoomAdmission({
      ...baseCtx,
      visibility: 'private',
      isExistingParticipant: true,
      isPrivateInvited: false,
    });
    expect(forgedParticipant.allowed).toBe(false);
    expect(forgedParticipant.status).toBe(403);

    const invited = evaluateRoomAdmission({
      ...baseCtx,
      visibility: 'private',
      isPrivateInvited: true,
    });
    expect(invited.allowed).toBe(true);
  });

  it('fails closed on NULL, empty, or plaintext stored room passwords', () => {
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: null,
        suppliedPassword: null,
        passwordMatches: true,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '   ',
        suppliedPassword: 'secret',
        passwordMatches: true,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: 'plaintext_unhashed',
        suppliedPassword: 'plaintext_unhashed',
        passwordMatches: true,
      }).allowed,
    ).toBe(false);
  });

  it('enforces password on first-time join, unverified rows, kick rejoin, and allows verified active reconnect', () => {
    // First-time join without password -> denied
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        isExistingParticipant: false,
        isPasswordVerifiedSession: false,
        suppliedPassword: null,
        passwordMatches: false,
      }).status,
    ).toBe(403);

    // Pre-existing unverified participant row cannot bypass password
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        isExistingParticipant: true,
        isPasswordVerifiedSession: false,
        suppliedPassword: null,
        passwordMatches: false,
      }).status,
    ).toBe(403);

    // Wrong password -> denied
    const wrong = evaluateRoomAdmission({
      ...baseCtx,
      visibility: 'password',
      storedPasswordHash: '$2a$06$hashedexample',
      suppliedPassword: 'wrong',
      passwordMatches: false,
    });
    expect(wrong.allowed).toBe(false);
    expect(wrong.status).toBe(403);

    // Correct password on first-time join -> allowed
    const ok = evaluateRoomAdmission({
      ...baseCtx,
      visibility: 'password',
      storedPasswordHash: '$2a$06$hashedexample',
      suppliedPassword: 'correct',
      passwordMatches: true,
    });
    expect(ok.allowed).toBe(true);

    // Legitimate active-session reconnect -> allowed without re-entering password
    const reconnect = evaluateRoomAdmission({
      ...baseCtx,
      visibility: 'password',
      storedPasswordHash: '$2a$06$hashedexample',
      isExistingParticipant: true,
      isPasswordVerifiedSession: true,
      suppliedPassword: null,
      passwordMatches: false,
    });
    expect(reconnect.allowed).toBe(true);

    // Kicked user (isExistingParticipant=false, isPasswordVerifiedSession=false) without password -> denied
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        isExistingParticipant: false,
        isPasswordVerifiedSession: false,
        suppliedPassword: null,
        passwordMatches: false,
      }).status,
    ).toBe(403);

    // Blocked user even with correct password -> denied
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        isRoomBlocked: true,
        suppliedPassword: 'correct',
        passwordMatches: true,
      }).status,
    ).toBe(403);

    // 5 failed attempts -> 429 rate limit
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        failedPasswordAttempts: 5,
        suppliedPassword: 'correct',
        passwordMatches: true,
      }).status,
    ).toBe(429);

    // Expired cooldown resets attempt state -> wrong gives 403, right gives 200
    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        failedPasswordAttempts: 0,
        isPasswordRateLimited: false,
        suppliedPassword: 'wrong',
        passwordMatches: false,
      }).status,
    ).toBe(403);

    expect(
      evaluateRoomAdmission({
        ...baseCtx,
        visibility: 'password',
        storedPasswordHash: '$2a$06$hashedexample',
        failedPasswordAttempts: 0,
        isPasswordRateLimited: false,
        suppliedPassword: 'correct',
        passwordMatches: true,
      }).allowed,
    ).toBe(true);

    // Rejoining after kick/leave cannot restore stale speaker role (canPublish=false)
    const kickedSpeakerRejoin = evaluateRoomAdmission({
      ...baseCtx,
      role: 'speaker',
      isExistingParticipant: false,
    });
    expect(kickedSpeakerRejoin.allowed).toBe(true);
    expect(kickedSpeakerRejoin.canPublish).toBe(false);
  });

  it('separates moderator mute from self-mute and prevents self-unmute override', () => {
    const listener = evaluateRoomAdmission({ ...baseCtx, role: 'listener' });
    expect(listener.canPublish).toBe(false);

    const globallyMutedSpeaker = evaluateRoomAdmission({
      ...baseCtx,
      role: 'speaker',
      isExistingParticipant: true,
      isGloballyMuted: true,
    });
    expect(globallyMutedSpeaker.canPublish).toBe(false);

    const modMutedSpeaker = evaluateRoomAdmission({
      ...baseCtx,
      role: 'speaker',
      isExistingParticipant: true,
      isModMuted: true,
    });
    expect(modMutedSpeaker.canPublish).toBe(false);
    expect(canSelfUnmute({ role: 'speaker', isGloballyMuted: false, isModMuted: true })).toBe(false);
    expect(canSelfUnmute({ role: 'speaker', isGloballyMuted: true, isModMuted: false })).toBe(false);

    // Self-muted speaker retains publish capability and can self-unmute
    const selfMutedSpeaker = evaluateRoomAdmission({
      ...baseCtx,
      role: 'speaker',
      isExistingParticipant: true,
      isSelfMuted: true,
      isModMuted: false,
    });
    expect(selfMutedSpeaker.canPublish).toBe(true);
    expect(selfMutedSpeaker.canPublishSources).toEqual(['microphone']);
    expect(canSelfUnmute({ role: 'speaker', isGloballyMuted: false, isModMuted: false })).toBe(true);
  });

  it('enforces max 12 concurrent participants strictly', () => {
    const full = evaluateRoomAdmission({ ...baseCtx, activeParticipantCount: 12, maxParticipants: 20 });
    expect(full.allowed).toBe(false);
    expect(full.status).toBe(409);
    expect(full.effectiveMaxParticipants).toBe(12);
  });

  it('enforces host vs co-host moderation boundaries', () => {
    expect(
      canModerateRoomAction({
        isAdmin: false,
        isHost: false,
        isCoHost: true,
        targetIsHost: false,
        targetIsAdmin: false,
        action: 'kick_participant',
      }),
    ).toBe(true);

    expect(
      canModerateRoomAction({
        isAdmin: false,
        isHost: false,
        isCoHost: true,
        targetIsHost: true,
        targetIsAdmin: false,
        action: 'kick_participant',
      }),
    ).toBe(false);

    expect(
      canModerateRoomAction({
        isAdmin: false,
        isHost: false,
        isCoHost: true,
        targetIsHost: false,
        targetIsAdmin: false,
        action: 'close_room',
      }),
    ).toBe(false);
  });

  it('ignores delayed disconnect webhooks from an earlier session after rejoin', () => {
    const rejoinedAt = 1_700_000_100_000;
    const oldLeaveEvent = 1_700_000_050_000;
    const freshLeaveEvent = 1_700_000_120_000;

    expect(shouldApplyDelayedDisconnect({ joinedAtMs: rejoinedAt, eventTimestampMs: oldLeaveEvent })).toBe(false);
    expect(shouldApplyDelayedDisconnect({ joinedAtMs: rejoinedAt, eventTimestampMs: freshLeaveEvent })).toBe(true);
  });

  it('allocates the next open speaker seat without duplicates and enforces 12-seat cap', () => {
    expect(allocateNextSpeakerSeat({ occupiedSeats: [1], existingSeat: null, maxParticipants: 12 })).toBe(2);
    expect(allocateNextSpeakerSeat({ occupiedSeats: [1, 2, 4], existingSeat: null, maxParticipants: 12 })).toBe(3);
    expect(
      allocateNextSpeakerSeat({
        occupiedSeats: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        existingSeat: null,
        maxParticipants: 12,
      }),
    ).toBeNull();
  });

  it('authorizes host promotion/demotion, keeps self-muted, preserves mod mute, and rejects NULL/invalid roles', () => {
    const nullRole = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: true,
      actorIsCoHost: false,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: false,
      targetIsGloballyMuted: false,
      occupiedSeats: [1],
      existingSeat: null,
      maxParticipants: 12,
      nextRole: null,
    });
    expect(nullRole.ok).toBe(false);
    expect(nullRole.status).toBe(400);

    const invalidRole = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: true,
      actorIsCoHost: false,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: false,
      targetIsGloballyMuted: false,
      occupiedSeats: [1],
      existingSeat: null,
      maxParticipants: 12,
      nextRole: 'super_admin',
    });
    expect(invalidRole.ok).toBe(false);
    expect(invalidRole.status).toBe(400);

    const unauthorized = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: false,
      actorIsCoHost: true,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: false,
      targetIsGloballyMuted: false,
      occupiedSeats: [1],
      existingSeat: null,
      maxParticipants: 12,
      nextRole: 'speaker',
    });
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.status).toBe(403);

    // Newly promoted speaker starts self-muted until explicitly unmuting
    const promoted = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: true,
      actorIsCoHost: false,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: false,
      targetIsGloballyMuted: false,
      occupiedSeats: [1],
      existingSeat: null,
      maxParticipants: 12,
      nextRole: 'speaker',
    });
    expect(promoted.ok).toBe(true);
    expect(promoted.seatNumber).toBe(2);
    expect(promoted.isSelfMuted).toBe(true);
    expect(promoted.canPublish).toBe(true);

    // Preserves existing moderator mute across promotion & demotion
    const modMutedPromoted = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: true,
      actorIsCoHost: false,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: true,
      targetIsGloballyMuted: false,
      occupiedSeats: [1],
      existingSeat: null,
      maxParticipants: 12,
      nextRole: 'speaker',
    });
    expect(modMutedPromoted.ok).toBe(true);
    expect(modMutedPromoted.isModMuted).toBe(true);
    expect(modMutedPromoted.canPublish).toBe(false);

    const demoted = evaluateSpeakerPromotion({
      actorIsAdmin: false,
      actorIsHost: true,
      actorIsCoHost: false,
      targetIsHost: false,
      targetIsActiveInRoom: true,
      targetIsModMuted: true,
      targetIsGloballyMuted: false,
      occupiedSeats: [1, 2],
      existingSeat: 2,
      maxParticipants: 12,
      nextRole: 'listener',
    });
    expect(demoted.ok).toBe(true);
    expect(demoted.seatNumber).toBeNull();
    expect(demoted.isModMuted).toBe(true);
    expect(demoted.canPublish).toBe(false);
  });

  it('rejects NULL/self ownership transfer and preserves mute + assigns unique seat on valid transfer', () => {
    expect(
      evaluateOwnershipTransfer({
        actorId: null,
        currentHostId: 'host-1',
        actorIsAdmin: false,
        newHostId: 'user-2',
        newHostIsActive: true,
        newHostExistingSeat: null,
        newHostIsModMuted: false,
        newHostIsGloballyMuted: false,
        occupiedSeats: [1],
        maxParticipants: 12,
      }).status,
    ).toBe(400);

    expect(
      evaluateOwnershipTransfer({
        actorId: 'host-1',
        currentHostId: 'host-1',
        actorIsAdmin: false,
        newHostId: 'host-1',
        newHostIsActive: true,
        newHostExistingSeat: 1,
        newHostIsModMuted: false,
        newHostIsGloballyMuted: false,
        occupiedSeats: [1],
        maxParticipants: 12,
      }).status,
    ).toBe(400);

    const valid = evaluateOwnershipTransfer({
      actorId: 'host-1',
      currentHostId: 'host-1',
      actorIsAdmin: false,
      newHostId: 'user-2',
      newHostIsActive: true,
      newHostExistingSeat: null,
      newHostIsModMuted: true,
      newHostIsGloballyMuted: false,
      occupiedSeats: [1],
      maxParticipants: 12,
    });
    expect(valid.ok).toBe(true);
    expect(valid.newHostSeat).toBe(2);
    expect(valid.newHostCanPublish).toBe(false);
  });
});
