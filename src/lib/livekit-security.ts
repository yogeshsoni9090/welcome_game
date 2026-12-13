export type RoomParticipantRole = 'host' | 'co_host' | 'speaker' | 'listener';

export interface AdmissionContext {
  isAuthenticated: boolean;
  dbError: boolean;
  isBanned: boolean;
  isSuspended: boolean;
  isGloballyMuted: boolean;
  isModMuted: boolean;
  isSelfMuted: boolean;
  isRoomBlocked: boolean;
  isAdmin: boolean;
  isHost: boolean;
  isPrivateInvited: boolean;
  isExistingParticipant: boolean;
  isPasswordVerifiedSession?: boolean;
  failedPasswordAttempts?: number;
  isPasswordRateLimited?: boolean;
  previousRoleBeforeDisconnect?: RoomParticipantRole;
  visibility: 'public' | 'private' | 'password';
  storedPasswordHash: string | null;
  suppliedPassword: string | null;
  passwordMatches: boolean;
  activeParticipantCount: number;
  maxParticipants: number;
  role: RoomParticipantRole;
}

export interface AdmissionDecision {
  allowed: boolean;
  status: number;
  reason?: string;
  canPublish: boolean;
  canPublishSources: string[];
  effectiveMaxParticipants: number;
}

/**
 * Pure policy evaluator mirroring migration 0007 + livekit-token Edge Function.
 * Unit tests verify this logic with mocked inputs; live PostgreSQL RPC/RLS
 * behavior must additionally be tested on a real Supabase instance.
 */
export function evaluateRoomAdmission(ctx: AdmissionContext): AdmissionDecision {
  const effectiveMaxParticipants = Math.min(Math.max(ctx.maxParticipants, 2), 12);

  if (ctx.dbError) {
    return {
      allowed: false,
      status: 500,
      reason: 'Database verification failed. Token refused.',
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  if (!ctx.isAuthenticated) {
    return {
      allowed: false,
      status: 401,
      reason: 'Authentication required.',
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  if (ctx.isBanned) {
    return {
      allowed: false,
      status: 403,
      reason: 'Account is permanently banned.',
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  if (ctx.isSuspended) {
    return {
      allowed: false,
      status: 403,
      reason: 'Account is temporarily suspended.',
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  if (!ctx.isAdmin && ctx.isRoomBlocked) {
    return {
      allowed: false,
      status: 403,
      reason: 'Blocked from rejoining this voice room.',
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  if (!ctx.isAdmin && !ctx.isHost) {
    if (ctx.visibility === 'private' && !ctx.isPrivateInvited) {
      return {
        allowed: false,
        status: 403,
        reason: 'Private room requires a host-issued invitation.',
        canPublish: false,
        canPublishSources: [],
        effectiveMaxParticipants,
      };
    }

    if (ctx.visibility === 'password') {
      if (!ctx.storedPasswordHash || ctx.storedPasswordHash.trim() === '' || !ctx.storedPasswordHash.startsWith('$2')) {
        return {
          allowed: false,
          status: 403,
          reason: 'Room password is missing or invalid (fail closed).',
          canPublish: false,
          canPublishSources: [],
          effectiveMaxParticipants,
        };
      }

      const hasVerifiedActiveSession = Boolean(ctx.isExistingParticipant && ctx.isPasswordVerifiedSession);
      if (!hasVerifiedActiveSession) {
        if (ctx.isPasswordRateLimited || (ctx.failedPasswordAttempts ?? 0) >= 5) {
          return {
            allowed: false,
            status: 429,
            reason: 'Too many incorrect password attempts. Locked for 5 minutes.',
            canPublish: false,
            canPublishSources: [],
            effectiveMaxParticipants,
          };
        }
        if (!ctx.suppliedPassword || ctx.suppliedPassword.trim() === '' || !ctx.passwordMatches) {
          return {
            allowed: false,
            status: 403,
            reason: 'Incorrect or missing room password.',
            canPublish: false,
            canPublishSources: [],
            effectiveMaxParticipants,
          };
        }
      }
    }
  }

  if (!ctx.isExistingParticipant && ctx.activeParticipantCount >= effectiveMaxParticipants) {
    return {
      allowed: false,
      status: 409,
      reason: `Room is full (${effectiveMaxParticipants}/${effectiveMaxParticipants}).`,
      canPublish: false,
      canPublishSources: [],
      effectiveMaxParticipants,
    };
  }

  // Kicked/disconnected speakers rejoin strictly as listener (never restore stale speaker/co_host)
  const effectiveRole: RoomParticipantRole =
    ctx.isHost ? 'host' : ctx.isExistingParticipant ? ctx.role : 'listener';
  const isSpeakerRole = effectiveRole === 'host' || effectiveRole === 'co_host' || effectiveRole === 'speaker';
  // Enforce BOTH global mute and moderator-imposed mute in JWT canPublish;
  // self-mute alone does not strip speaker capability.
  const canPublish = isSpeakerRole && !ctx.isGloballyMuted && !ctx.isModMuted;

  return {
    allowed: true,
    status: 200,
    canPublish,
    canPublishSources: canPublish ? ['microphone'] : [],
    effectiveMaxParticipants,
  };
}

export function canSelfUnmute(params: {
  role: RoomParticipantRole;
  isGloballyMuted: boolean;
  isModMuted: boolean;
}): boolean {
  if (params.isGloballyMuted || params.isModMuted) return false;
  return params.role === 'host' || params.role === 'co_host' || params.role === 'speaker';
}

export function shouldApplyDelayedDisconnect(params: {
  joinedAtMs: number;
  eventTimestampMs: number;
}): boolean {
  // Ignore delayed disconnect webhooks from before the user's latest rejoin
  return params.joinedAtMs <= params.eventTimestampMs + 5000;
}

export function allocateNextSpeakerSeat(params: {
  occupiedSeats: number[];
  existingSeat: number | null;
  maxParticipants: number;
}): number | null {
  const maxSeats = Math.min(Math.max(params.maxParticipants, 2), 12);
  if (params.existingSeat !== null && params.existingSeat >= 1 && params.existingSeat <= maxSeats) {
    return params.existingSeat;
  }
  const taken = new Set(params.occupiedSeats);
  for (let seat = 1; seat <= maxSeats; seat++) {
    if (!taken.has(seat)) return seat;
  }
  return null;
}

export function evaluateSpeakerPromotion(params: {
  actorIsAdmin: boolean;
  actorIsHost: boolean;
  actorIsCoHost: boolean;
  targetIsHost: boolean;
  targetIsActiveInRoom: boolean;
  targetIsModMuted: boolean;
  targetIsGloballyMuted: boolean;
  occupiedSeats: number[];
  existingSeat: number | null;
  maxParticipants: number;
  nextRole: 'speaker' | 'co_host' | 'listener' | null | string;
}): {
  ok: boolean;
  status: number;
  seatNumber: number | null;
  canPublish: boolean;
  isSelfMuted: boolean;
  isModMuted: boolean;
  error?: string;
} {
  if (!params.nextRole || !['speaker', 'co_host', 'listener'].includes(params.nextRole)) {
    return {
      ok: false,
      status: 400,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
      error: 'Invalid or NULL target role.',
    };
  }
  if (!params.actorIsAdmin && !params.actorIsHost) {
    return {
      ok: false,
      status: 403,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
      error: 'Only the room host or an admin can promote/demote speakers.',
    };
  }
  if (!params.targetIsActiveInRoom) {
    return {
      ok: false,
      status: 404,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
      error: 'Participant is not active in this room.',
    };
  }
  if (params.targetIsHost) {
    return {
      ok: false,
      status: 400,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
      error: 'Cannot change host role directly.',
    };
  }
  if (params.nextRole === 'listener') {
    return {
      ok: true,
      status: 200,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
    };
  }
  const seat = allocateNextSpeakerSeat({
    occupiedSeats: params.occupiedSeats,
    existingSeat: params.existingSeat,
    maxParticipants: params.maxParticipants,
  });
  if (seat === null) {
    return {
      ok: false,
      status: 409,
      seatNumber: null,
      canPublish: false,
      isSelfMuted: true,
      isModMuted: params.targetIsModMuted,
      error: 'All speaker seats are occupied.',
    };
  }
  // Newly promoted speakers stay self-muted until explicit unmute; preserve mod & global mute!
  const canPublish = !params.targetIsModMuted && !params.targetIsGloballyMuted;
  return {
    ok: true,
    status: 200,
    seatNumber: seat,
    canPublish,
    isSelfMuted: true,
    isModMuted: params.targetIsModMuted,
  };
}

export function evaluateOwnershipTransfer(params: {
  actorId: string | null;
  currentHostId: string;
  actorIsAdmin: boolean;
  newHostId: string | null;
  newHostIsActive: boolean;
  newHostExistingSeat: number | null;
  newHostIsModMuted: boolean;
  newHostIsGloballyMuted: boolean;
  occupiedSeats: number[];
  maxParticipants: number;
}): {
  ok: boolean;
  status: number;
  newHostSeat: number | null;
  newHostCanPublish: boolean;
  error?: string;
} {
  if (!params.actorId || !params.newHostId) {
    return { ok: false, status: 400, newHostSeat: null, newHostCanPublish: false, error: 'Actor and new host IDs are required.' };
  }
  if (!params.actorIsAdmin && params.actorId !== params.currentHostId) {
    return { ok: false, status: 403, newHostSeat: null, newHostCanPublish: false, error: 'Only current host or admin can transfer ownership.' };
  }
  if (params.newHostId === params.currentHostId) {
    return { ok: false, status: 400, newHostSeat: null, newHostCanPublish: false, error: 'Target user is already the current room host.' };
  }
  if (!params.newHostIsActive) {
    return { ok: false, status: 404, newHostSeat: null, newHostCanPublish: false, error: 'New host must be active in room.' };
  }
  const seat =
    allocateNextSpeakerSeat({
      occupiedSeats: params.occupiedSeats,
      existingSeat: params.newHostExistingSeat,
      maxParticipants: params.maxParticipants,
    }) ?? 1;
  return {
    ok: true,
    status: 200,
    newHostSeat: seat,
    newHostCanPublish: !params.newHostIsModMuted && !params.newHostIsGloballyMuted,
  };
}

export function canModerateRoomAction(params: {
  isAdmin: boolean;
  isHost: boolean;
  isCoHost: boolean;
  targetIsHost: boolean;
  targetIsAdmin: boolean;
  action:
    | 'kick_participant'
    | 'block_from_room'
    | 'mute_participant'
    | 'promote_speaker'
    | 'demote_speaker'
    | 'promote_co_host'
    | 'close_room'
    | 'transfer_room_ownership';
}): boolean {
  if (params.isAdmin) return true;
  if (params.isHost) return true;
  if (!params.isCoHost) return false;

  const coHostAllowed = ['kick_participant', 'block_from_room', 'mute_participant'].includes(params.action);
  if (!coHostAllowed) return false;
  if (params.targetIsHost || params.targetIsAdmin) return false;
  return true;
}
