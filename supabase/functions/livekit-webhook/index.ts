// Supabase Edge Function: livekit-webhook
// Verifies official LiveKit Webhook JWT (Authorization header + SHA-256 body hash),
// deduplicates webhook replays via livekit_webhook_events,
// enforces ban/kick/mute on participant_joined (prevents old JWT replay),
// and handles delayed participant_left / room_finished reconciliation safely.
// Deploy with: supabase functions deploy livekit-webhook --no-verify-jwt

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8Array(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let binary = '';
  for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
  return btoa(binary);
}

async function verifyLiveKitWebhookJwt(token: string, rawBody: string, apiKey: string, apiSecret: string): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const [headerB64, payloadB64, sigB64] = parts;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const ok = await crypto.subtle.verify(
    'HMAC',
    key,
    base64UrlToUint8Array(sigB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  if (!ok) return false;

  const claims = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64)));
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== apiKey) return false;
  if (typeof claims.exp === 'number' && claims.exp < now - 30) return false;

  const bodyHash = await sha256Base64(rawBody);
  return claims.sha256 === bodyHash;
}

async function livekitTwirp(
  livekitUrl: string,
  apiKey: string,
  apiSecret: string,
  endpoint: 'RemoveParticipant' | 'UpdateParticipant',
  body: Record<string, unknown>,
  roomName: string,
) {
  const httpUrl = livekitUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: apiKey,
      nbf: now - 10,
      exp: now + 60,
      video: { roomAdmin: true, room: roomName },
    }),
  );
  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;

  await fetch(`${httpUrl}/twirp/livekit.RoomService/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const apiKey = Deno.env.get('LIVEKIT_API_KEY')?.trim();
  const apiSecret = Deno.env.get('LIVEKIT_API_SECRET')?.trim();
  const livekitUrl = Deno.env.get('LIVEKIT_URL')?.trim();
  if (!apiKey || !apiSecret || !livekitUrl) return new Response('LiveKit secrets missing', { status: 503 });

  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const rawBody = await req.text();

  const valid = await verifyLiveKitWebhookJwt(token, rawBody, apiKey, apiSecret);
  if (!valid) return new Response('Invalid LiveKit webhook signature', { status: 401 });

  let event: Record<string, any>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }
  const eventId = String(event.id || `${event.event}:${event.room?.name}:${event.participant?.sid || event.createdAt}`);
  const roomName = event.room?.name as string | undefined;
  const identity = event.participant?.identity as string | undefined;
  const eventTs = event.createdAt ? new Date(Number(event.createdAt) * 1000).toISOString() : new Date().toISOString();

  const adminClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // Deduplicate webhook replays
  const { error: dupErr } = await adminClient.from('livekit_webhook_events').insert({
    event_id: eventId,
    event_type: String(event.event || 'unknown'),
    room_name: roomName || null,
  });
  if (dupErr) {
    return new Response(JSON.stringify({ status: 'duplicate_ignored' }), { status: 200 });
  }

  if (!roomName) return new Response(JSON.stringify({ status: 'ignored' }), { status: 200 });

  // Prevent previously issued unexpired JWTs from bypassing kick, ban, password rotation, or moderation on reconnect
  if (event.event === 'participant_joined' && identity) {
    const { data: room } = await adminClient
      .from('rooms')
      .select('id, status, visibility, host_id, password_updated_at')
      .eq('livekit_room_name', roomName)
      .maybeSingle();
    const { data: prof } = await adminClient
      .from('profiles')
      .select('is_banned, suspended_until, global_muted_until')
      .eq('id', identity)
      .maybeSingle();

    const suspended = Boolean(prof?.suspended_until && new Date(prof.suspended_until).getTime() > Date.now());
    if (!room || room.status !== 'live' || !prof || prof.is_banned || suspended) {
      await livekitTwirp(livekitUrl, apiKey, apiSecret, 'RemoveParticipant', { room: roomName, identity }, roomName);
      return new Response(JSON.stringify({ status: 'evicted_banned_or_ended' }), { status: 200 });
    }

    const [{ data: adminRow }, { data: roomBan }, { data: inviteRow }, { data: part }] = await Promise.all([
      adminClient.from('admin_roles').select('role').eq('user_id', identity).maybeSingle(),
      adminClient.from('room_bans').select('id').eq('room_id', room.id).eq('user_id', identity).maybeSingle(),
      adminClient.from('room_invites').select('id').eq('room_id', room.id).eq('user_id', identity).maybeSingle(),
      adminClient
        .from('room_participants')
        .select('role, is_mod_muted, left_at, password_verified_at')
        .eq('room_id', room.id)
        .eq('user_id', identity)
        .maybeSingle(),
    ]);

    const isAdminOrHost = Boolean(adminRow) || room.host_id === identity;
    const privateCheckFailed = room.visibility === 'private' && !isAdminOrHost && !inviteRow;
    const passwordCheckFailed =
      room.visibility === 'password' &&
      !isAdminOrHost &&
      (!part?.password_verified_at ||
        new Date(part.password_verified_at).getTime() < new Date(room.password_updated_at || 0).getTime());

    if ((!isAdminOrHost && roomBan) || !part || part.left_at !== null || privateCheckFailed || passwordCheckFailed) {
      await livekitTwirp(livekitUrl, apiKey, apiSecret, 'RemoveParticipant', { room: roomName, identity }, roomName);
      return new Response(JSON.stringify({ status: 'evicted_unauthorized_reconnect' }), { status: 200 });
    }

    const globalMuted = Boolean(prof.global_muted_until && new Date(prof.global_muted_until).getTime() > Date.now());
    const canSpeak = ['host', 'co_host', 'speaker'].includes(part.role) && !part.is_mod_muted && !globalMuted;
    if (!canSpeak) {
      await livekitTwirp(
        livekitUrl,
        apiKey,
        apiSecret,
        'UpdateParticipant',
        {
          room: roomName,
          identity,
          permission: { can_subscribe: true, can_publish: false, can_publish_data: true, can_publish_sources: [] },
        },
        roomName,
      );
    }
  } else if (event.event === 'participant_left' && identity) {
    await adminClient.rpc('reconcile_livekit_disconnect', {
      p_livekit_room_name: roomName,
      p_user_id: identity,
      p_room_finished: false,
      p_event_timestamp: eventTs,
    });
  } else if (event.event === 'room_finished') {
    await adminClient.rpc('reconcile_livekit_disconnect', {
      p_livekit_room_name: roomName,
      p_user_id: null,
      p_room_finished: true,
      p_event_timestamp: eventTs,
    });
  }

  return new Response(JSON.stringify({ status: 'ok', event: event.event }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});
