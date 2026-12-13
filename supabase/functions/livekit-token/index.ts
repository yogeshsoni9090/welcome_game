// Supabase Edge Function: livekit-token
// Final hardened LiveKit token issuer:
// - Race-safe admission via verify_and_admit_room_participant()
// - Enforces BOTH moderator mute and global mute in JWT canPublish
// - Restricts publishing strictly to ['microphone'] for host/co_host/speaker
// - Enforces LiveKit server-side max_participants <= 12
// - Safe try/catch admission rollback (no .catch() on PostgREST builders)
// - Always returns CORS headers on every success, preflight, and error response

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signJwt(apiKey: string, apiSecret: string, claims: Record<string, unknown>): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function ensureLiveKitRoom(
  livekitUrl: string,
  apiKey: string,
  apiSecret: string,
  roomName: string,
  maxParticipants: number,
): Promise<void> {
  const httpUrl = livekitUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '');
  const now = Math.floor(Date.now() / 1000);
  const adminToken = await signJwt(apiKey, apiSecret, {
    iss: apiKey,
    nbf: now - 10,
    exp: now + 60,
    video: { roomCreate: true, roomAdmin: true, room: roomName },
  });

  const res = await fetch(`${httpUrl}/twirp/livekit.RoomService/CreateRoom`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: roomName,
      max_participants: Math.min(maxParticipants, 12),
      empty_timeout: 300,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LiveKit CreateRoom failed (${res.status}): ${errText || 'Check LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET.'}`);
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  let admittedRoomId: string | null = null;
  let userSupabase: ReturnType<typeof createClient> | null = null;

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return jsonResponse({ error: 'Missing Authorization header. Please sign in first.' }, 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
    const supabaseAnon = Deno.env.get('SUPABASE_ANON_KEY')?.trim();
    const livekitKey = Deno.env.get('LIVEKIT_API_KEY')?.trim();
    const livekitSecret = Deno.env.get('LIVEKIT_API_SECRET')?.trim();
    const livekitUrl = Deno.env.get('LIVEKIT_URL')?.trim();

    if (!supabaseUrl || !supabaseAnon || !livekitKey || !livekitSecret || !livekitUrl) {
      return jsonResponse({ error: 'LiveKit or Supabase server secrets are not configured.' }, 503);
    }

    userSupabase = createClient(supabaseUrl, supabaseAnon, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user }, error: authErr } = await userSupabase.auth.getUser();
    if (authErr || !user) {
      return jsonResponse({ error: 'Unauthorized: invalid or expired session.' }, 401);
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : null;

    if (!roomId) {
      return jsonResponse({ error: 'roomId is required.' }, 400);
    }

    const { data: admission, error: admitErr } = await userSupabase.rpc('verify_and_admit_room_participant', {
      p_room_id: roomId,
      p_password: password,
    });

    // FAIL CLOSED: never issue a token if authorization check fails
    if (admitErr || !admission) {
      return jsonResponse(
        { error: admitErr?.message || 'Unable to verify room access. Please try again.' },
        500,
      );
    }

    if (!admission.ok) {
      return jsonResponse(
        { error: admission.error || 'Access denied.', code: admission.code },
        Number(admission.status) || 403,
      );
    }

    admittedRoomId = roomId;

    const role = String(admission.role || 'listener');
    const isGloballyMuted = Boolean(admission.is_globally_muted);
    const isModMuted = Boolean(admission.is_mod_muted);
    const isSelfMuted = Boolean(admission.is_self_muted);
    const isSpeakerRole = role === 'host' || role === 'co_host' || role === 'speaker';
    const canPublishAudio = isSpeakerRole && !isGloballyMuted && !isModMuted;
    const maxParticipants = Math.min(Number(admission.max_participants) || 12, 12);

    // If a displaced speaker had their seat reassigned to the returning host,
    // immediately push LiveKit UpdateParticipant(can_publish=false) using service_role if configured.
    const displacedUserId = typeof admission.displaced_user_id === 'string' ? admission.displaced_user_id : null;
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
    if (displacedUserId && serviceRole) {
      const httpUrl = livekitUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '');
      const nowAdmin = Math.floor(Date.now() / 1000);
      const adminToken = await signJwt(livekitKey, livekitSecret, {
        iss: livekitKey,
        nbf: nowAdmin - 10,
        exp: nowAdmin + 60,
        video: { roomAdmin: true, room: admission.livekit_room_name },
      });
      await fetch(`${httpUrl}/twirp/livekit.RoomService/UpdateParticipant`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: admission.livekit_room_name,
          identity: displacedUserId,
          permission: { can_subscribe: true, can_publish: false, can_publish_data: true, can_publish_sources: [] },
        }),
      }).catch(() => {});
    }

    await ensureLiveKitRoom(livekitUrl, livekitKey, livekitSecret, admission.livekit_room_name, maxParticipants);

    const now = Math.floor(Date.now() / 1000);
    const token = await signJwt(livekitKey, livekitSecret, {
      iss: livekitKey,
      sub: user.id,
      name: String(admission.display_name || 'Player'),
      nbf: now - 10,
      exp: now + 300, // 5-minute short-lived token
      video: {
        room: admission.livekit_room_name,
        roomJoin: true,
        canPublish: canPublishAudio,
        canPublishSources: canPublishAudio ? ['microphone'] : [],
        canSubscribe: true,
        canPublishData: true,
      },
    });

    return jsonResponse({
      token,
      url: livekitUrl,
      roomName: admission.livekit_room_name,
      role,
      canPublish: canPublishAudio,
      isMuted: isGloballyMuted || isModMuted || isSelfMuted,
      isModMuted,
      isGloballyMuted,
      maxParticipants,
    });
  } catch (err) {
    const originalMessage = err instanceof Error ? err.message : 'Unexpected token server error.';
    console.error('[livekit-token] Error issuing token:', originalMessage);

    // Safe rollback using async/await try/catch (never .catch() on PostgREST builder)
    if (admittedRoomId && userSupabase) {
      try {
        const { error: rollbackErr } = await userSupabase.rpc('leave_voice_room', {
          p_room_id: admittedRoomId,
        });
        if (rollbackErr) {
          console.error('[livekit-token] Rollback leave_voice_room error:', rollbackErr.message);
        }
      } catch (rollbackEx) {
        console.error('[livekit-token] Rollback exception:', rollbackEx);
      }
    }

    return jsonResponse({ error: originalMessage }, 500);
  }
});
