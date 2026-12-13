// Supabase Edge Function: admin-actions
// Verifies admin_roles, host, and co_host permissions strictly server-side,
// captures and distinguishes DB/permission errors from 404 Not Found,
// enforces mute/kick/ban/speaker-promotion/ownership-transfer on LiveKit,
// and logs every action to admin_audit_logs.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function livekitTwirp(
  endpoint: 'RemoveParticipant' | 'UpdateParticipant' | 'DeleteRoom',
  body: Record<string, unknown>,
  roomName?: string,
  retries = 3,
): Promise<{ ok: boolean; error?: string }> {
  const livekitUrl = Deno.env.get('LIVEKIT_URL')?.trim();
  const apiKey = Deno.env.get('LIVEKIT_API_KEY')?.trim();
  const apiSecret = Deno.env.get('LIVEKIT_API_SECRET')?.trim();
  if (!livekitUrl || !apiKey || !apiSecret) {
    return { ok: false, error: 'LiveKit credentials missing in Edge Function secrets' };
  }

  const httpUrl = livekitUrl.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/$/, '');
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: apiKey,
      nbf: now - 10,
      exp: now + 60,
      video: { roomAdmin: true, room: roomName, roomCreate: true },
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
  const token = `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;

  let lastError = 'Unknown LiveKit error';
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${httpUrl}/twirp/livekit.RoomService/${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (res.ok) return { ok: true };
      const detail = await res.text().catch(() => '');
      lastError = `LiveKit ${endpoint} (${res.status}): ${detail}`;
      // Retry on transient 5xx or 429; 404 on RemoveParticipant means participant already gone
      if (res.status === 404 && endpoint === 'RemoveParticipant') return { ok: true };
      if (res.status < 500 && res.status !== 429) return { ok: false, error: lastError };
    } catch (err) {
      lastError = (err as Error).message;
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, attempt * 150));
    }
  }
  return { ok: false, error: lastError };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return jsonResponse({ error: 'Unauthorized: missing Authorization header' }, 401);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim();
    const supabaseAnon = Deno.env.get('SUPABASE_ANON_KEY')?.trim();
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
    if (!supabaseUrl || !supabaseAnon || !serviceRole) {
      console.error('[admin-actions] Missing server env:', {
        hasUrl: Boolean(supabaseUrl),
        hasAnon: Boolean(supabaseAnon),
        hasServiceRole: Boolean(serviceRole),
      });
      return jsonResponse({ error: 'Server environment is incomplete.' }, 503);
    }

    const userClient = createClient(supabaseUrl, supabaseAnon, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authHeader } },
    });
    const adminClient = createClient(supabaseUrl, serviceRole, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) {
      console.error('[admin-actions] auth.getUser failed:', userErr?.message || 'no user');
      return jsonResponse({ error: 'Unauthorized: invalid or expired session' }, 401);
    }

    const { data: roleRow, error: roleErr } = await adminClient
      .from('admin_roles')
      .select('role')
      .eq('user_id', user.id)
      .maybeSingle();

    if (roleErr) {
      console.error('[admin-actions] admin_roles lookup error:', {
        code: roleErr.code,
        message: roleErr.message,
      });
      return jsonResponse({ error: `Database error verifying admin role: ${roleErr.message}` }, 500);
    }

    const isAdmin = Boolean(roleRow);
    let parsedBody: { action?: string; payload?: Record<string, unknown> } = {};
    try {
      parsedBody = (await req.json()) as { action?: string; payload?: Record<string, unknown> };
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body' }, 400);
    }

    const action = String(parsedBody.action || '');
    const payload = (parsedBody.payload || {}) as Record<string, unknown>;

    const logAudit = async (targetUserId: string | null, roomId: string | null, reason?: string) => {
      const { error: auditErr } = await adminClient.from('admin_audit_logs').insert({
        actor_id: user.id,
        target_user_id: targetUserId,
        room_id: roomId,
        action,
        reason: reason || null,
        details: payload,
      });
      if (auditErr) {
        console.error('[admin-actions] admin_audit_logs insert error:', {
          code: auditErr.code,
          message: auditErr.message,
          action,
        });
      }
    };

    const removeUserFromAllLiveRooms = async (targetUserId: string) => {
      const { data: activeRows, error: activeErr } = await adminClient
        .from('room_participants')
        .select('room_id, rooms(livekit_room_name)')
        .eq('user_id', targetUserId)
        .is('left_at', null);

      if (activeErr) {
        console.error('[admin-actions] removeUserFromAllLiveRooms query error:', {
          code: activeErr.code,
          message: activeErr.message,
        });
        return false;
      }
      if (!activeRows) return true;

      let synced = true;
      for (const row of activeRows) {
        const lkName = Array.isArray(row.rooms)
          ? row.rooms[0]?.livekit_room_name
          : (row.rooms as { livekit_room_name?: string } | null)?.livekit_room_name;
        if (lkName) {
          const lk = await livekitTwirp('RemoveParticipant', { room: lkName, identity: targetUserId }, lkName);
          if (!lk.ok) synced = false;
        }
      }
      const { error: updErr } = await adminClient
        .from('room_participants')
        .update({ left_at: new Date().toISOString(), seat_number: null })
        .eq('user_id', targetUserId)
        .is('left_at', null);
      if (updErr) {
        console.error('[admin-actions] removeUserFromAllLiveRooms update error:', updErr.message);
      }
      return synced;
    };

    const COHOST_ALLOWED = ['kick_participant', 'block_from_room', 'mute_participant'];
    const HOST_ONLY_ROOM_ACTIONS = [
      'close_room',
      'transfer_room_ownership',
      'promote_speaker',
      'demote_speaker',
      'promote_co_host',
      'invite_to_private_room',
      'evict_unverified_participants',
      'update_room_security',
    ];

    if ([...COHOST_ALLOWED, ...HOST_ONLY_ROOM_ACTIONS].includes(action)) {
      const roomId = String(payload.roomId || '').trim();
      const targetUserId = payload.targetUserId ? String(payload.targetUserId).trim() : undefined;
      const reason = payload.reason ? String(payload.reason) : undefined;
      const isMuted = payload.isMuted !== undefined ? Boolean(payload.isMuted) : true;

      if (!UUID_RE.test(roomId)) {
        return jsonResponse({ error: 'Invalid or missing roomId UUID.' }, 400);
      }

      // Query room explicitly with error differentiation (never mask DB/permission errors as 404!)
      const { data: room, error: roomErr } = await adminClient
        .from('rooms')
        .select('host_id, livekit_room_name, status')
        .eq('id', roomId)
        .maybeSingle();

      if (roomErr) {
        console.error('[admin-actions] rooms lookup failed:', {
          code: roomErr.code,
          message: roomErr.message,
          hint: roomErr.hint,
          roomId,
          action,
        });
        const isPermErr = roomErr.code === '42501' || roomErr.message.toLowerCase().includes('permission');
        return jsonResponse(
          {
            error: isPermErr
              ? `Database permission error reading room: ${roomErr.message}`
              : `Database error reading room: ${roomErr.message}`,
            code: roomErr.code,
          },
          isPermErr ? 403 : 500,
        );
      }

      if (!room) {
        console.error('[admin-actions] Room not found in public.rooms:', { roomId, action, actorId: user.id });
        return jsonResponse({ error: 'Room not found' }, 404);
      }

      const isHost = room.host_id === user.id;
      let isCoHost = false;
      if (!isAdmin && !isHost) {
        const { data: callerPart, error: callerErr } = await adminClient
          .from('room_participants')
          .select('role')
          .eq('room_id', roomId)
          .eq('user_id', user.id)
          .is('left_at', null)
          .maybeSingle();

        if (callerErr) {
          console.error('[admin-actions] caller room_participants lookup failed:', {
            code: callerErr.code,
            message: callerErr.message,
          });
          return jsonResponse({ error: `Database error verifying room role: ${callerErr.message}` }, 500);
        }
        isCoHost = callerPart?.role === 'co_host';
      }

      const allowed = isAdmin || isHost || (isCoHost && COHOST_ALLOWED.includes(action));
      if (!allowed) return jsonResponse({ error: 'Forbidden: insufficient room moderation permissions' }, 403);

      let livekitSynced = false;
      let livekitError: string | undefined;
      let resultMeta: Record<string, unknown> = {};

      if ((action === 'kick_participant' || action === 'block_from_room' || action === 'mute_participant') && targetUserId) {
        const modAction = action === 'kick_participant' ? 'kick' : action === 'block_from_room' ? 'block' : 'mute';
        const { data: modRes, error: modErr } = await adminClient.rpc('moderate_room_participant', {
          p_room_id: roomId,
          p_actor_id: user.id,
          p_target_user_id: targetUserId,
          p_action: modAction,
          p_is_muted: isMuted,
          p_reason: reason || null,
        });
        if (modErr) {
          console.error('[admin-actions] moderate_room_participant RPC error:', modErr.message);
          return jsonResponse({ error: modErr.message }, 500);
        }
        if (!modRes || !modRes.ok) {
          return jsonResponse({ error: modRes?.error || 'Moderation failed.' }, Number(modRes?.status) || 403);
        }

        if (modAction === 'kick' || modAction === 'block') {
          const lk = await livekitTwirp(
            'RemoveParticipant',
            { room: room.livekit_room_name, identity: targetUserId },
            room.livekit_room_name,
          );
          livekitSynced = lk.ok;
          livekitError = lk.error;
        } else {
          const canPublish = Boolean(modRes.can_publish);
          const lk = await livekitTwirp(
            'UpdateParticipant',
            {
              room: room.livekit_room_name,
              identity: targetUserId,
              permission: {
                can_subscribe: true,
                can_publish: canPublish,
                can_publish_data: true,
                can_publish_sources: canPublish ? ['MICROPHONE'] : [],
              },
            },
            room.livekit_room_name,
          );
          livekitSynced = lk.ok;
          livekitError = lk.error;

          if (!lk.ok && !canPublish) {
            const evict = await livekitTwirp(
              'RemoveParticipant',
              { room: room.livekit_room_name, identity: targetUserId },
              room.livekit_room_name,
            );
            if (evict.ok) {
              livekitSynced = true;
              livekitError = 'LiveKit permission update failed; participant was disconnected to enforce mute.';
            }
          }
        }
      } else if ((action === 'promote_speaker' || action === 'promote_co_host' || action === 'demote_speaker') && targetUserId) {
        const nextRole =
          action === 'promote_co_host' ? 'co_host' : action === 'promote_speaker' ? 'speaker' : 'listener';

        const { data: promoRes, error: promoErr } = await adminClient.rpc('promote_or_demote_room_participant', {
          p_room_id: roomId,
          p_actor_id: user.id,
          p_target_user_id: targetUserId,
          p_next_role: nextRole,
        });

        if (promoErr) {
          console.error('[admin-actions] promote_or_demote_room_participant RPC error:', promoErr.message);
          return jsonResponse({ error: `Database promotion failed: ${promoErr.message}` }, 500);
        }
        if (!promoRes || !promoRes.ok) {
          return jsonResponse(
            { error: promoRes?.error || 'Could not update participant role or seat.' },
            Number(promoRes?.status) || 400,
          );
        }

        const canPublish = Boolean(promoRes.can_publish);
        resultMeta = {
          role: promoRes.role,
          seatNumber: promoRes.seat_number,
          canPublish,
          isModMuted: Boolean(promoRes.is_mod_muted),
        };

        const lk = await livekitTwirp(
          'UpdateParticipant',
          {
            room: room.livekit_room_name,
            identity: targetUserId,
            permission: {
              can_subscribe: true,
              can_publish: canPublish,
              can_publish_data: true,
              can_publish_sources: canPublish ? ['MICROPHONE'] : [],
            },
          },
          room.livekit_room_name,
        );
        livekitSynced = lk.ok;
        livekitError = lk.error;

        if (!lk.ok && !canPublish) {
          const evict = await livekitTwirp(
            'RemoveParticipant',
            { room: room.livekit_room_name, identity: targetUserId },
            room.livekit_room_name,
          );
          if (evict.ok) {
            livekitSynced = true;
            livekitError = 'LiveKit permission update failed; participant was disconnected to enforce restriction.';
          }
        }
      } else if (action === 'invite_to_private_room' && targetUserId) {
        const { error: invErr } = await adminClient.from('room_invites').upsert({
          room_id: roomId,
          user_id: targetUserId,
          invited_by: user.id,
        });
        if (invErr) return jsonResponse({ error: invErr.message }, 500);
        livekitSynced = true;
      } else if (action === 'update_room_security') {
        const nextVisibility = payload.visibility ? String(payload.visibility) : null;
        const nextPassword = typeof payload.password === 'string' ? payload.password : null;
        const nextMax = payload.maxParticipants !== undefined ? Number(payload.maxParticipants) : null;

        const { data: secRes, error: secErr } = await adminClient.rpc('update_room_security_settings', {
          p_room_id: roomId,
          p_actor_id: user.id,
          p_visibility: nextVisibility,
          p_password: nextPassword,
          p_max_participants: nextMax,
        });
        if (secErr) return jsonResponse({ error: secErr.message }, 500);
        if (!secRes || !secRes.ok) {
          return jsonResponse({ error: secRes?.error || 'Could not update room security settings.' }, Number(secRes?.status) || 400);
        }

        const evictIds = Array.isArray(secRes.evict_user_ids) ? (secRes.evict_user_ids as string[]) : [];
        const failedEvictions: string[] = [];
        livekitSynced = true;
        for (const uid of evictIds) {
          const lk = await livekitTwirp('RemoveParticipant', { room: room.livekit_room_name, identity: uid }, room.livekit_room_name, 3);
          if (!lk.ok) {
            livekitSynced = false;
            livekitError = lk.error;
            failedEvictions.push(uid);
          }
        }
        resultMeta = { visibility: secRes.visibility, maxParticipants: secRes.max_participants, evictedCount: evictIds.length, failedEvictions };
      } else if (action === 'evict_unverified_participants') {
        const { data: unverifiedRows } = await adminClient
          .from('room_participants')
          .select('user_id')
          .eq('room_id', roomId)
          .is('left_at', null)
          .is('password_verified_at', null)
          .neq('user_id', room.host_id);
        livekitSynced = true;
        if (unverifiedRows) {
          for (const row of unverifiedRows) {
            const lk = await livekitTwirp(
              'RemoveParticipant',
              { room: room.livekit_room_name, identity: row.user_id },
              room.livekit_room_name,
            );
            if (!lk.ok) livekitSynced = false;
          }
        }
      } else if (action === 'close_room') {
        const { error: closeErr } = await adminClient
          .from('rooms')
          .update({ status: 'ended', ended_at: new Date().toISOString(), participant_count: 0 })
          .eq('id', roomId);
        if (closeErr) return jsonResponse({ error: closeErr.message }, 500);

        const { error: partCloseErr } = await adminClient
          .from('room_participants')
          .update({ left_at: new Date().toISOString(), seat_number: null })
          .eq('room_id', roomId)
          .is('left_at', null);
        if (partCloseErr) {
          console.error('[admin-actions] close_room room_participants update error:', partCloseErr.message);
        }

        const lk = await livekitTwirp('DeleteRoom', { room: room.livekit_room_name }, room.livekit_room_name);
        livekitSynced = lk.ok;
        livekitError = lk.error;
      } else if (action === 'transfer_room_ownership' && targetUserId) {
        const { data: xferRes, error: xferErr } = await adminClient.rpc('transfer_room_host', {
          p_room_id: roomId,
          p_actor_id: user.id,
          p_new_host_id: targetUserId,
        });
        if (xferErr) {
          console.error('[admin-actions] transfer_room_host RPC error:', xferErr.message);
          return jsonResponse({ error: xferErr.message }, 500);
        }
        if (!xferRes || !xferRes.ok) {
          return jsonResponse({ error: xferRes?.error || 'Ownership transfer failed.' }, Number(xferRes?.status) || 403);
        }

        const newHostCanPublish = Boolean(xferRes.new_host_can_publish);
        const oldHostCanPublish = Boolean(xferRes.old_host_can_publish);
        const oldHostId = String(xferRes.old_host_id || room.host_id);

        const [newLk, oldLk] = await Promise.all([
          livekitTwirp(
            'UpdateParticipant',
            {
              room: room.livekit_room_name,
              identity: targetUserId,
              permission: {
                can_subscribe: true,
                can_publish: newHostCanPublish,
                can_publish_data: true,
                can_publish_sources: newHostCanPublish ? ['MICROPHONE'] : [],
              },
            },
            room.livekit_room_name,
          ),
          livekitTwirp(
            'UpdateParticipant',
            {
              room: room.livekit_room_name,
              identity: oldHostId,
              permission: {
                can_subscribe: true,
                can_publish: oldHostCanPublish,
                can_publish_data: true,
                can_publish_sources: oldHostCanPublish ? ['MICROPHONE'] : [],
              },
            },
            room.livekit_room_name,
          ),
        ]);

        if (!newLk.ok && !newHostCanPublish) {
          await livekitTwirp('RemoveParticipant', { room: room.livekit_room_name, identity: targetUserId }, room.livekit_room_name);
        }
        if (!oldLk.ok && !oldHostCanPublish) {
          await livekitTwirp('RemoveParticipant', { room: room.livekit_room_name, identity: oldHostId }, room.livekit_room_name);
        }

        livekitSynced = newLk.ok && oldLk.ok;
        livekitError = newLk.error || oldLk.error;
        resultMeta = { seatNumber: xferRes.new_host_seat };
      }

      await logAudit(targetUserId || null, roomId, reason);
      return jsonResponse({ status: 'ok', action, livekitSynced, livekitError, ...resultMeta });
    }

    if (!isAdmin) return jsonResponse({ error: 'Forbidden: platform administrator access required' }, 403);

    switch (action) {
      case 'ban_user': {
        const targetUserId = String(payload.targetUserId || '');
        const reason = payload.reason ? String(payload.reason) : 'Policy violation';
        const { error: banErr } = await adminClient
          .from('profiles')
          .update({ is_banned: true, ban_reason: reason })
          .eq('id', targetUserId);
        if (banErr) return jsonResponse({ error: banErr.message }, 500);
        const livekitSynced = await removeUserFromAllLiveRooms(targetUserId);
        await logAudit(targetUserId, null, reason);
        return jsonResponse({ status: 'banned', livekitSynced });
      }
      case 'suspend_user': {
        const targetUserId = String(payload.targetUserId || '');
        const hours = Number(payload.hours || 24);
        const reason = payload.reason ? String(payload.reason) : `Suspended for ${hours}h`;
        const until = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        const { error: suspErr } = await adminClient
          .from('profiles')
          .update({ suspended_until: until, ban_reason: reason })
          .eq('id', targetUserId);
        if (suspErr) return jsonResponse({ error: suspErr.message }, 500);
        const livekitSynced = await removeUserFromAllLiveRooms(targetUserId);
        await logAudit(targetUserId, null, reason);
        return jsonResponse({ status: 'suspended', until, livekitSynced });
      }
      case 'global_mute_user': {
        const targetUserId = String(payload.targetUserId || '');
        const hours = Number(payload.hours || 12);
        const reason = payload.reason ? String(payload.reason) : `Globally muted for ${hours}h`;
        const until = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        const { error: gmErr } = await adminClient
          .from('profiles')
          .update({ global_muted_until: until })
          .eq('id', targetUserId);
        if (gmErr) return jsonResponse({ error: gmErr.message }, 500);

        const { data: activeRows, error: activeErr } = await adminClient
          .from('room_participants')
          .select('room_id, rooms(livekit_room_name)')
          .eq('user_id', targetUserId)
          .is('left_at', null);
        if (activeErr) {
          console.error('[admin-actions] global_mute_user active rooms query error:', activeErr.message);
        }
        if (activeRows) {
          for (const row of activeRows) {
            const lkName = Array.isArray(row.rooms)
              ? row.rooms[0]?.livekit_room_name
              : (row.rooms as { livekit_room_name?: string } | null)?.livekit_room_name;
            if (lkName) {
              await livekitTwirp(
                'UpdateParticipant',
                {
                  room: lkName,
                  identity: targetUserId,
                  permission: { can_subscribe: true, can_publish: false, can_publish_data: true, can_publish_sources: [] },
                },
                lkName,
              );
            }
          }
        }
        await logAudit(targetUserId, null, reason);
        return jsonResponse({ status: 'global_muted', until });
      }
      case 'unban_user': {
        const targetUserId = String(payload.targetUserId || '');
        const { error: unbanErr } = await adminClient
          .from('profiles')
          .update({ is_banned: false, ban_reason: null, suspended_until: null, global_muted_until: null })
          .eq('id', targetUserId);
        if (unbanErr) return jsonResponse({ error: unbanErr.message }, 500);
        await logAudit(targetUserId, null, 'Restored account access');
        return jsonResponse({ status: 'unbanned' });
      }
      case 'add_admin_note': {
        const targetUserId = String(payload.targetUserId || '');
        const note = String(payload.note || '');
        const { error: noteErr } = await adminClient
          .from('profiles')
          .update({ admin_notes: note })
          .eq('id', targetUserId);
        if (noteErr) return jsonResponse({ error: noteErr.message }, 500);
        await logAudit(targetUserId, null, 'Updated admin notes');
        return jsonResponse({ status: 'note_saved' });
      }
      case 'resolve_report': {
        const reportId = String(payload.reportId || '');
        const status = String(payload.status || 'resolved');
        const note = payload.note ? String(payload.note) : null;
        const targetUserId = payload.targetUserId ? String(payload.targetUserId) : null;
        const { error: repErr } = await adminClient
          .from('reports')
          .update({ status, admin_note: note, resolved_by: user.id, updated_at: new Date().toISOString() })
          .eq('id', reportId);
        if (repErr) return jsonResponse({ error: repErr.message }, 500);
        await logAudit(targetUserId, null, `Report ${reportId} marked ${status}`);
        return jsonResponse({ status: 'report_updated' });
      }
      default:
        return jsonResponse({ error: 'Unknown admin action' }, 400);
    }
  } catch (err) {
    console.error('[admin-actions] Unhandled exception:', err instanceof Error ? err.message : err);
    return jsonResponse({ error: (err as Error).message || 'Admin action failed' }, 500);
  }
});
