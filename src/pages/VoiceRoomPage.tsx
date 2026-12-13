import { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Room as LiveKitRoom, RoomEvent, Track, type RemoteParticipant, type RemoteTrack } from 'livekit-client';
import {
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
  Gift,
  Send,
  Shield,
  Users,
  Crown,
  X,
  UserMinus,
  Radio,
  Ban,
  Flag,
  Power,
  ArrowRightLeft,
  Headphones,
  Lock,
  AlertTriangle,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { GiftAnimationOverlay, GiftIcon, type ActiveGiftEffect } from '@/components/ui/GiftAnimationOverlay';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { requestLiveKitToken } from '@/lib/services';
import {
  ROOM_WITH_HOST_SELECT,
  ROOM_PARTICIPANTS_SELECT,
  ROOM_MESSAGES_SELECT,
  canConnectToVoiceRoom,
} from '@/lib/room-queries';
import { DEFAULT_GIFTS } from '@/lib/constants';
import { formatCoins } from '@/lib/utils';
import type { GiftItem, ReportCategory, Room, RoomMessage, RoomParticipant } from '@/types/database';

const TOTAL_SEATS = 12;

const REPORT_CATEGORY_OPTIONS: { value: ReportCategory; label: string }[] = [
  { value: 'abusive_language', label: 'Abusive language' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'threats', label: 'Threats' },
  { value: 'spam', label: 'Spam' },
  { value: 'inappropriate_behaviour', label: 'Inappropriate behaviour' },
  { value: 'fake_account', label: 'Fake account' },
  { value: 'other', label: 'Other' },
];

export function VoiceRoomPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const navigate = useNavigate();
  const { user, profile, wallet, isAdmin, loading: authLoading, refreshWallet } = useAuth();
  const { pushToast } = useToast();

  const [room, setRoom] = useState<Room | null>(null);
  const [roomLoading, setRoomLoading] = useState(true);
  const [roomLoadError, setRoomLoadError] = useState<string | null>(null);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [livekitRoster, setLivekitRoster] = useState<Record<string, { identity: string; name: string }>>({});
  const [activeSpeakerIds, setActiveSpeakerIds] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [gifts, setGifts] = useState<GiftItem[]>(DEFAULT_GIFTS);
  const [chatText, setChatText] = useState('');
  const [isMuted, setIsMuted] = useState(true);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [connectedVoice, setConnectedVoice] = useState(false);
  const [joiningVoice, setJoiningVoice] = useState(false);
  const [canPublishAudio, setCanPublishAudio] = useState(false);
  const [roomPassword, setRoomPassword] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockingRoom, setUnlockingRoom] = useState(false);
  const [roomGateError, setRoomGateError] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [showGiftTray, setShowGiftTray] = useState(false);
  const [giftReceiverId, setGiftReceiverId] = useState<string>('');
  const [giftEffect, setGiftEffect] = useState<ActiveGiftEffect | null>(null);

  // Report modal state
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  const [reportCategory, setReportCategory] = useState<ReportCategory>('abusive_language');
  const [reportDetails, setReportDetails] = useState('');

  const lkRoomRef = useRef<LiveKitRoom | null>(null);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const speakerOnRef = useRef(speakerOn);
  const connectingRef = useRef(false);

  useEffect(() => {
    speakerOnRef.current = speakerOn;
    if (!audioContainerRef.current) return;
    const audios = audioContainerRef.current.querySelectorAll('audio');
    audios.forEach((el) => {
      el.muted = !speakerOn;
    });
  }, [speakerOn]);

  const attachRemoteAudioTrack = useCallback((track: RemoteTrack, participant: RemoteParticipant) => {
    if (track.kind !== Track.Kind.Audio || !audioContainerRef.current) return;
    // Prevent duplicate audio elements for the same track SID
    const existing = audioContainerRef.current.querySelector(`[data-track-sid="${track.sid}"]`);
    if (existing) existing.remove();

    const audioEl = track.attach() as HTMLAudioElement;
    audioEl.dataset.trackSid = track.sid || participant.identity;
    audioEl.autoplay = true;
    audioEl.muted = !speakerOnRef.current;
    audioEl.setAttribute('playsinline', 'true');
    audioContainerRef.current.appendChild(audioEl);

    audioEl.play().catch(() => {
      setAudioBlocked(true);
    });
  }, []);

  const detachRemoteAudioTrack = useCallback((track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio) return;
    track.detach().forEach((el) => el.remove());
  }, []);

  const cleanupLiveKit = useCallback(() => {
    if (lkRoomRef.current) {
      lkRoomRef.current.removeAllListeners();
      lkRoomRef.current.disconnect();
      lkRoomRef.current = null;
    }
    if (audioContainerRef.current) {
      audioContainerRef.current.innerHTML = '';
    }
    setConnectedVoice(false);
    setCanPublishAudio(false);
    setLivekitRoster({});
    setActiveSpeakerIds(new Set());
    setAudioBlocked(false);
  }, []);

  const loadRoom = useCallback(async () => {
    if (!roomId || !isSupabaseConfigured) {
      setRoom(null);
      setParticipants([]);
      setMessages([]);
      setRoomLoadError(
        !isSupabaseConfigured
          ? 'Backend is not configured. Connect Supabase in .env.local to join voice rooms.'
          : 'Missing room identifier.',
      );
      setRoomLoading(false);
      return;
    }

    try {
      const [roomRes, partRes, msgRes, giftRes] = await Promise.all([
        supabase
          .from('rooms')
          .select(ROOM_WITH_HOST_SELECT)
          .eq('id', roomId)
          .maybeSingle(),
        supabase
          .from('room_participants')
          .select(ROOM_PARTICIPANTS_SELECT)
          .eq('room_id', roomId)
          .is('left_at', null)
          .order('joined_at', { ascending: true }),
        supabase
          .from('room_messages')
          .select(ROOM_MESSAGES_SELECT)
          .eq('room_id', roomId)
          .order('created_at', { ascending: true })
          .limit(50),
        supabase.from('gifts').select('*').eq('is_active', true).order('sort_order'),
      ]);

      if (roomRes.error) {
        const msg = `Failed to load room: ${roomRes.error.message}`;
        setRoom(null);
        setParticipants([]);
        setRoomLoadError(msg);
        setVoiceError(msg);
        cleanupLiveKit();
        return;
      }

      if (!roomRes.data) {
        setRoom(null);
        setParticipants([]);
        setRoomLoadError('Room not found or you do not have permission to access this room.');
        cleanupLiveKit();
        return;
      }

      setRoom((roomRes.data as unknown) as Room);
      setRoomLoadError(null);
      setGiftReceiverId(roomRes.data.host_id);

      if (partRes.error) {
        setParticipants([]);
        setVoiceError(`Failed to load participants: ${partRes.error.message}`);
      } else if (partRes.data) {
        setParticipants((partRes.data as unknown) as RoomParticipant[]);
      }

      if (msgRes.data) setMessages((msgRes.data as unknown) as RoomMessage[]);
      if (giftRes.data && giftRes.data.length > 0) setGifts(giftRes.data as GiftItem[]);
    } catch (err) {
      const msg = `Failed to load room: ${(err as Error).message}`;
      setRoom(null);
      setParticipants([]);
      setRoomLoadError(msg);
      setVoiceError(msg);
      cleanupLiveKit();
    } finally {
      setRoomLoading(false);
    }
  }, [roomId, cleanupLiveKit]);

  useEffect(() => {
    if (!roomId || !isSupabaseConfigured) {
      setRoom(null);
      setParticipants([]);
      setMessages([]);
      setRoomLoadError(
        !isSupabaseConfigured
          ? 'Backend is not configured. Connect Supabase in .env.local to join voice rooms.'
          : 'Missing room identifier.',
      );
      setRoomLoading(false);
      return;
    }
    if (authLoading) {
      setRoomLoading(true);
      return;
    }
    if (!user) {
      setRoom(null);
      setParticipants([]);
      setMessages([]);
      setRoomLoadError(null);
      setRoomLoading(false);
      cleanupLiveKit();
      return;
    }
    setRoomLoading(true);
    setRoomLoadError(null);
    setRoom(null);
    setParticipants([]);
    setMessages([]);
    loadRoom();

    const channel = supabase
      .channel(`room:${roomId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'room_participants', filter: `room_id=eq.${roomId}` },
        () => loadRoom(),
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${roomId}` },
        () => loadRoom(),
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'room_messages', filter: `room_id=eq.${roomId}` },
        () => loadRoom(),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
      cleanupLiveKit();
    };
  }, [roomId, authLoading, user, loadRoom, cleanupLiveKit]);

  const isHost = Boolean(user && room && room.host_id === user.id);
  const myParticipant = participants.find((p) => p.user_id === user?.id);
  const isCoHost = myParticipant?.role === 'co_host';
  const canModerate = isHost || isCoHost || isAdmin;
  const requiresRoomEntryGate = Boolean(
    room &&
      (room.visibility === 'password' || room.visibility === 'private') &&
      !isHost &&
      !isAdmin &&
      !myParticipant,
  );

  // If access is revoked or room fails closed while connected (e.g. kicked, banned,
  // password changed, room ended, or metadata load failure), immediately disconnect LiveKit.
  useEffect(() => {
    if (
      connectedVoice &&
      (requiresRoomEntryGate || Boolean(roomLoadError) || !room || room.status !== 'live')
    ) {
      setRoomPassword('');
      setPasswordInput('');
      cleanupLiveKit();
    }
  }, [requiresRoomEntryGate, connectedVoice, roomLoadError, room, cleanupLiveKit]);

  const handleUnlockRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomId || !user) {
      pushToast('info', 'Sign in required', 'Sign in first to enter this room.');
      return;
    }
    if (room?.visibility === 'password' && !passwordInput.trim()) {
      setRoomGateError('Please enter the room password.');
      return;
    }
    setUnlockingRoom(true);
    setRoomGateError(null);
    try {
      const { data, error } = await supabase.rpc('verify_and_admit_room_participant', {
        p_room_id: roomId,
        p_password: room?.visibility === 'password' ? passwordInput.trim() : null,
      });
      if (error) throw error;
      if (!data || !data.ok) {
        throw new Error(data?.error || 'Room access denied.');
      }
      if (room?.visibility === 'password') {
        setRoomPassword(passwordInput.trim());
      }
      await loadRoom();
      pushToast('success', 'Room Unlocked', 'You may now join the voice stream and room chat.');
    } catch (err) {
      const msg = (err as Error).message || 'Incorrect password or access denied.';
      setRoomGateError(msg);
      pushToast('error', 'Access Denied', msg);
    } finally {
      setUnlockingRoom(false);
    }
  };

  // Keep local mic publish permission synchronized when Supabase Realtime delivers a promotion/demotion
  useEffect(() => {
    if (!connectedVoice || !myParticipant) return;
    const roleAllowsMic = ['host', 'co_host', 'speaker'].includes(myParticipant.role);
    const lkCanPublish = Boolean(lkRoomRef.current?.localParticipant.permissions?.canPublish);
    if (roleAllowsMic && lkCanPublish) {
      setCanPublishAudio(true);
    } else if (!roleAllowsMic) {
      setCanPublishAudio(false);
      setIsMuted(true);
      lkRoomRef.current?.localParticipant.setMicrophoneEnabled(false).catch(() => {});
    }
  }, [connectedVoice, myParticipant]);

  const syncLiveKitRoster = useCallback((lkRoom: LiveKitRoom) => {
    const next: Record<string, { identity: string; name: string }> = {
      [lkRoom.localParticipant.identity]: {
        identity: lkRoom.localParticipant.identity,
        name: lkRoom.localParticipant.name || 'You',
      },
    };
    lkRoom.remoteParticipants.forEach((rp) => {
      next[rp.identity] = {
        identity: rp.identity,
        name: rp.name || 'Player',
      };
    });
    setLivekitRoster(next);
  }, []);

  const connectLiveKit = async (forceReconnect = false) => {
    if (connectingRef.current || joiningVoice || (connectedVoice && !forceReconnect)) return;
    if (!roomId) return;

    const guard = canConnectToVoiceRoom({
      userId: user?.id,
      room,
      roomLoading,
      roomLoadError,
      requiresRoomEntryGate,
    });
    if (!guard.allowed) {
      const reason = guard.reason || 'Room access could not be verified.';
      setVoiceError(reason);
      pushToast(guard.title === 'Sign in required' ? 'info' : 'error', guard.title || 'Access Denied', reason);
      return;
    }

    setVoiceError(null);
    let suppliedPassword = roomPassword.trim() || undefined;
    if (room?.visibility === 'password' && !isHost && !isAdmin && !suppliedPassword) {
      const entered = window.prompt('Enter room password to join voice chat:');
      if (!entered) return;
      suppliedPassword = entered;
      setRoomPassword(entered);
    }

    connectingRef.current = true;
    setJoiningVoice(true);

    try {
      cleanupLiveKit();

      const { token, url, canPublish, isMuted: serverMuted, isModMuted, isGloballyMuted } = await requestLiveKitToken(
        roomId,
        suppliedPassword,
      );

      const lkRoom = new LiveKitRoom({
        adaptiveStream: true,
        dynacast: true,
      });

      lkRoom.on(RoomEvent.Disconnected, () => {
        setRoomPassword('');
        setPasswordInput('');
        cleanupLiveKit();
      });

      lkRoom.on(RoomEvent.ParticipantConnected, () => {
        syncLiveKitRoster(lkRoom);
        loadRoom();
      });

      lkRoom.on(RoomEvent.ParticipantDisconnected, () => {
        syncLiveKitRoster(lkRoom);
        loadRoom();
      });

      lkRoom.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
        attachRemoteAudioTrack(track, participant);
      });

      lkRoom.on(RoomEvent.TrackUnsubscribed, (track) => {
        detachRemoteAudioTrack(track);
      });

      lkRoom.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        setActiveSpeakerIds(new Set(speakers.map((s) => s.identity)));
      });

      lkRoom.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        setAudioBlocked(!lkRoom.canPlaybackAudio);
      });

      lkRoom.on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
        if (participant.identity === lkRoom.localParticipant.identity) {
          const allowedNow = Boolean(participant.permissions?.canPublish);
          setCanPublishAudio(allowedNow);
          if (!allowedNow) {
            setIsMuted(true);
            lkRoom.localParticipant.setMicrophoneEnabled(false).catch(() => {});
          }
          loadRoom();
        }
      });

      await lkRoom.connect(url, token);

      // Unlock browser audio playback cleanly inside user click gesture
      try {
        await lkRoom.startAudio();
        setAudioBlocked(!lkRoom.canPlaybackAudio);
      } catch {
        setAudioBlocked(true);
      }

      // Attach any already-published remote audio tracks that arrived during connect
      lkRoom.remoteParticipants.forEach((rp) => {
        rp.trackPublications.forEach((pub) => {
          if (pub.isSubscribed && pub.track) {
            attachRemoteAudioTrack(pub.track, rp);
          }
        });
      });

      const allowMic = Boolean(canPublish && !isGloballyMuted && !isModMuted && !serverMuted);
      setCanPublishAudio(Boolean(canPublish && !isGloballyMuted && !isModMuted));
      setIsMuted(!allowMic);
      if (allowMic) {
        try {
          await lkRoom.localParticipant.setMicrophoneEnabled(true);
        } catch (micErr) {
          setIsMuted(true);
          pushToast('error', 'Microphone Permission Needed', (micErr as Error).message);
        }
      }

      lkRoomRef.current = lkRoom;
      syncLiveKitRoster(lkRoom);
      setConnectedVoice(true);
      await loadRoom();

      pushToast(
        'success',
        'Voice connected',
        allowMic
          ? 'LiveKit audio connected. Your microphone is live.'
          : isGloballyMuted
          ? 'Connected in listen-only mode (globally muted by admin).'
          : isModMuted
          ? 'Connected muted by room moderator (you cannot self-unmute).'
          : canPublish
          ? 'Connected muted (tap Unmute Mic when ready).'
          : 'Connected in listen-only mode.',
      );
    } catch (err) {
      cleanupLiveKit();
      const msg = (err as Error).message;
      setVoiceError(msg);
      pushToast('error', 'LiveKit Access Denied', msg);
    } finally {
      connectingRef.current = false;
      setJoiningVoice(false);
    }
  };

  const handleEnableBrowserAudio = async () => {
    if (!lkRoomRef.current) return;
    try {
      await lkRoomRef.current.startAudio();
      setAudioBlocked(!lkRoomRef.current.canPlaybackAudio);
      if (audioContainerRef.current) {
        audioContainerRef.current.querySelectorAll('audio').forEach((el) => {
          el.muted = !speakerOn;
          el.play().catch(() => {});
        });
      }
      pushToast('success', 'Audio Enabled', 'You can now hear all speakers in the room.');
    } catch (err) {
      pushToast('error', 'Audio Playback Blocked', (err as Error).message);
    }
  };

  const toggleMute = async () => {
    if (!user || !roomId || !isSupabaseConfigured) return;
    const roleAllowsMic = Boolean(myParticipant && ['host', 'co_host', 'speaker'].includes(myParticipant.role));
    if (connectedVoice && !canPublishAudio && !roleAllowsMic) {
      pushToast('info', 'Listen-only mode', 'Only hosts, co-hosts, and speakers can unmute their microphone.');
      return;
    }
    const next = !isMuted;
    const { data: res, error } = await supabase.rpc('toggle_my_room_mute', {
      p_room_id: roomId,
      p_is_muted: next,
    });
    if (error || (res && res.ok === false)) {
      pushToast('error', 'Microphone Restricted', error?.message || res?.error || 'Cannot change mute state.');
      return;
    }

    // If newly promoted speaker's LiveKit participant permission hasn't updated yet,
    // cleanly re-establish LiveKit connection with freshly signed speaker JWT.
    if (!next && lkRoomRef.current && !lkRoomRef.current.localParticipant.permissions?.canPublish) {
      cleanupLiveKit();
      await connectLiveKit(true);
      return;
    }

    setIsMuted(next);
    if (lkRoomRef.current) {
      try {
        await lkRoomRef.current.localParticipant.setMicrophoneEnabled(!next);
      } catch (micErr) {
        pushToast('error', 'Microphone Error', (micErr as Error).message);
      }
    }
    loadRoom();
  };

  const handleLeave = async () => {
    cleanupLiveKit();
    if (user && roomId && isSupabaseConfigured) {
      await supabase.rpc('leave_voice_room', { p_room_id: roomId });
    }
    navigate('/');
  };

  const runRoomModAction = async (action: string, targetUserId?: string, reason?: string) => {
    if (!roomId || !canModerate) return;
    const { data, error } = await supabase.functions.invoke('admin-actions', {
      body: { action, payload: { roomId, targetUserId, reason } },
    });
    if (error) {
      let msg = error.message;
      if ('context' in error && error.context && typeof (error.context as Response).json === 'function') {
        try {
          const body = await (error.context as Response).json();
          if (body?.error) msg = body.error;
        } catch {
          // keep fallback message
        }
      }
      setVoiceError(msg);
      pushToast('error', 'Moderation Failed', msg);
      return;
    }

    if (data?.livekitError) {
      pushToast('info', 'Role Updated (Audio Sync Warning)', `${data.livekitError}`);
    } else {
      pushToast(
        'success',
        'Room Updated',
        data?.seatNumber
          ? `Moved to Speaker Seat #${data.seatNumber}.`
          : `${action.replace(/_/g, ' ')} enforced server-side.`,
      );
    }

    if (action === 'close_room') {
      cleanupLiveKit();
      navigate('/');
    } else {
      await loadRoom();
    }
  };

  const handleMuteParticipant = async (targetUserId: string, currentlyMuted: boolean) => {
    if (!roomId || !canModerate) return;
    const { error } = await supabase.functions.invoke('admin-actions', {
      body: {
        action: 'mute_participant',
        payload: { roomId, targetUserId, isMuted: !currentlyMuted },
      },
    });
    if (error) {
      pushToast('error', 'Mute Failed', error.message);
      return;
    }
    pushToast('info', currentlyMuted ? 'Unmuted' : 'Muted', 'Participant microphone state enforced on LiveKit & database.');
    loadRoom();
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !reportTargetId || !isSupabaseConfigured) return;
    const { error } = await supabase.from('reports').insert({
      reporter_id: user.id,
      reported_user_id: reportTargetId,
      room_id: roomId,
      category: reportCategory,
      reason: REPORT_CATEGORY_OPTIONS.find((o) => o.value === reportCategory)?.label || reportCategory,
      details: reportDetails.trim(),
    });
    if (error) pushToast('error', 'Report Failed', error.message);
    else {
      pushToast('success', 'Report Submitted', 'Our administrators will review this report.');
      setReportTargetId(null);
      setReportDetails('');
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatText.trim() || !user || !roomId || !isSupabaseConfigured) return;
    const text = chatText.trim();
    setChatText('');
    await supabase.from('room_messages').insert({
      room_id: roomId,
      sender_id: user.id,
      kind: 'chat',
      content: text,
    });
  };

  const handleSendGift = async (gift: GiftItem) => {
    if (!user || !isSupabaseConfigured) {
      pushToast('info', 'Backend required', 'Sign in with Supabase connected to send verified gifts.');
      return;
    }
    const receiver = giftReceiverId || room?.host_id;
    if (!receiver || receiver === user.id) {
      pushToast('error', 'Select receiver', 'Choose another participant in the room to gift.');
      return;
    }
    try {
      const idempotencyKey = `${user.id}:${gift.id}:${Date.now()}`;
      const { error } = await supabase.rpc('send_virtual_gift', {
        p_gift_id: gift.id,
        p_receiver_id: receiver,
        p_room_id: roomId,
        p_quantity: 1,
        p_idempotency_key: idempotencyKey,
      });
      if (error) throw error;

      const receiverProfile = participants.find((p) => p.user_id === receiver)?.profile;
      setGiftEffect({
        id: idempotencyKey,
        giftName: gift.name,
        iconKey: gift.icon_key,
        senderName: profile?.display_name || 'Player',
        receiverName: receiverProfile?.display_name || room?.host?.display_name || 'Host',
        quantity: 1,
      });
      window.setTimeout(() => setGiftEffect(null), 3200);
      await refreshWallet();
      setShowGiftTray(false);
    } catch (err) {
      pushToast('error', 'Gift failed', (err as Error).message);
    }
  };

  // Partition seated speakers (1..12) and unseated listeners + LiveKit fallback roster
  const seats = Array.from({ length: TOTAL_SEATS }, (_, idx) => {
    const seatNo = idx + 1;
    const occupant = participants.find((p) => p.seat_number === seatNo);
    return { seatNo, occupant };
  });

  const dbUserIds = new Set(participants.map((p) => p.user_id));
  const listeners = participants.filter((p) => p.seat_number === null || p.role === 'listener');
  const livekitOnlyListeners = Object.values(livekitRoster).filter((lk) => !dbUserIds.has(lk.identity));
  const totalParticipantCount = Math.max(participants.length, Object.keys(livekitRoster).length);

  if (roomLoading && !room && !roomLoadError) {
    return (
      <div className="max-w-md mx-auto py-16">
        <div className="glass-card rounded-3xl p-8 border border-white/10 text-center space-y-3">
          <Radio className="w-8 h-8 text-brand-violet mx-auto animate-pulse" />
          <h1 className="font-display text-lg font-bold">Loading Voice Room…</h1>
          <p className="text-xs text-slate-400">Verifying room metadata and access permissions.</p>
        </div>
      </div>
    );
  }

  if (!authLoading && !user && isSupabaseConfigured) {
    return (
      <div className="max-w-md mx-auto py-12">
        <div className="glass-card rounded-3xl p-6 sm:p-8 border border-brand-violet/30 space-y-5 text-center">
          <div className="w-14 h-14 rounded-2xl bg-brand-violet/15 border border-brand-violet/30 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7 text-brand-cyan" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold">Sign In to Explore Rooms</h1>
            <p className="text-xs text-slate-400">
              Sign in or create an account to view participants and join live voice rooms.
            </p>
          </div>
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex-1 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Back Home
            </button>
            <button
              type="button"
              onClick={() => navigate('/auth')}
              className="flex-1 py-3 rounded-xl bg-brand-gradient text-xs font-semibold text-white shadow-glow"
            >
              Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (roomLoadError || !room) {
    return (
      <div className="max-w-md mx-auto py-12">
        <div className="glass-card rounded-3xl p-6 sm:p-8 border border-rose-500/30 space-y-5 text-center">
          <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-7 h-7 text-rose-300" />
          </div>
          <div className="space-y-1.5">
            <h1 className="font-display text-xl font-bold">Unable to Open Voice Room</h1>
            <p className="text-xs text-rose-200">{roomLoadError || 'Room metadata could not be verified.'}</p>
            <p className="text-[11px] text-slate-400">
              Voice connection and room controls remain locked until room authorization loads cleanly.
            </p>
          </div>
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/discover')}
              className="flex-1 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Back to Rooms
            </button>
            <button
              type="button"
              onClick={() => {
                setRoomLoading(true);
                setRoomLoadError(null);
                loadRoom();
              }}
              className="flex-1 py-3 rounded-xl bg-brand-gradient text-xs font-semibold text-white shadow-glow"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (requiresRoomEntryGate) {
    return (
      <div className="max-w-md mx-auto py-10">
        <form onSubmit={handleUnlockRoom} className="glass-card rounded-3xl p-6 sm:p-8 border border-amber-500/30 space-y-5 text-center">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7 text-amber-300" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-xl font-bold">{room?.title || 'Protected Voice Room'}</h1>
            <p className="text-xs text-slate-400">
              {room?.visibility === 'password'
                ? 'This room is password-protected. Enter the room password to view participants, chat, and join audio.'
                : 'This is a private room. Only invited participants may enter.'}
            </p>
          </div>

          {room?.visibility === 'password' && (
            <input
              type="password"
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="Enter room password"
              autoFocus
              required
              className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/15 text-sm text-white focus:outline-none focus:border-brand-amber"
            />
          )}

          {roomGateError && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">
              {roomGateError}
            </div>
          )}

          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/discover')}
              className="flex-1 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={unlockingRoom}
              className="flex-1 py-3 rounded-xl bg-brand-gradient text-xs font-semibold text-white shadow-glow disabled:opacity-60"
            >
              {unlockingRoom ? 'Verifying…' : room?.visibility === 'password' ? 'Unlock Room' : 'Verify Invite'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Hidden mounted container where remote LiveKit WebRTC <audio> elements play */}
      <div ref={audioContainerRef} className="hidden" aria-hidden="true" />
      <GiftAnimationOverlay effect={giftEffect} />

      {/* Room Header */}
      <div className="glass-card rounded-3xl p-5 border border-brand-violet/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${
                room.status === 'live'
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-500/20 text-slate-300 border-slate-500/30'
              }`}
            >
              <Radio className="w-3 h-3" /> {room.status === 'live' ? 'Live' : 'Ended'}
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider bg-white/5 text-slate-300 border border-white/10">
              {room.visibility}
            </span>
            <span className="text-xs text-slate-400 inline-flex items-center gap-1">
              <Users className="w-3.5 h-3.5" /> {totalParticipantCount} / {room.max_participants ?? TOTAL_SEATS} Participants
            </span>
            {room.host?.display_name && (
              <span className="text-xs text-slate-400 inline-flex items-center gap-1">
                <Crown className="w-3.5 h-3.5 text-brand-gold" /> Host: {room.host.display_name}
              </span>
            )}
          </div>
          <h1 className="font-display text-xl sm:text-2xl font-bold">{room?.title || 'Voice Room Arena'}</h1>
          <p className="text-xs text-slate-300">
            {room?.announcement || 'Welcome! Connect LiveKit credentials on the server to enable live audio between devices.'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!connectedVoice ? (
            <button
              onClick={() => connectLiveKit()}
              disabled={joiningVoice || room.status !== 'live'}
              className="px-4 py-2 rounded-xl bg-brand-gradient text-xs font-semibold shadow-glow inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              <Mic className="w-4 h-4" /> {joiningVoice ? 'Connecting…' : room.status !== 'live' ? 'Room Ended' : 'Join Voice Audio'}
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-xs font-semibold">
              LiveKit Connected
            </span>
          )}
          {(isHost || isAdmin) && room?.visibility === 'private' && room?.status === 'live' && (
            <button
              onClick={() => {
                const targetId = window.prompt('Enter the User UUID to invite to this private room:');
                if (targetId?.trim()) {
                  runRoomModAction('invite_to_private_room', targetId.trim(), 'Private room invitation');
                }
              }}
              className="px-3 py-2 rounded-xl bg-obsidian-900 hover:bg-white/5 text-brand-cyan border border-brand-cyan/30 text-xs font-semibold"
            >
              + Invite User
            </button>
          )}
          {(isHost || isAdmin) && room?.status === 'live' && (
            <button
              onClick={() => runRoomModAction('close_room', undefined, 'Closed by host/admin')}
              className="px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/30 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Power className="w-4 h-4" /> Close Room
            </button>
          )}
          <button
            onClick={handleLeave}
            className="px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <PhoneOff className="w-4 h-4" /> Leave
          </button>
        </div>
      </div>

      {audioBlocked && connectedVoice && (
        <div className="rounded-2xl p-3.5 bg-brand-cyan/15 border border-brand-cyan/40 flex items-center justify-between gap-3 text-xs text-cyan-100">
          <span>Browser autoplay blocked incoming voice audio. Tap to unlock room sound.</span>
          <button
            onClick={handleEnableBrowserAudio}
            className="px-3.5 py-1.5 rounded-xl bg-brand-cyan text-obsidian-950 font-bold shrink-0"
          >
            Enable Audio
          </button>
        </div>
      )}

      {voiceError && (
        <div className="rounded-2xl p-3.5 bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">{voiceError}</div>
      )}

      <div className="grid lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 space-y-5">
          {/* 12-Seat Stage */}
          <section className="glass-card rounded-3xl p-5 border border-white/10">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-slate-300">12-Seat Voice Stage</h2>
              {canModerate && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                  <Shield className="w-3.5 h-3.5" /> {isAdmin ? 'Admin Controls Active' : 'Host Controls Active'}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
              {seats.map(({ seatNo, occupant }) => (
                <div
                  key={seatNo}
                  className={`relative rounded-2xl p-3 flex flex-col items-center justify-center gap-2 border min-h-[132px] transition-all ${
                    occupant ? 'bg-obsidian-850/90 border-brand-violet/35' : 'bg-obsidian-900/50 border-white/5 border-dashed'
                  }`}
                >
                  <span className="absolute top-2 left-2.5 text-[10px] font-bold text-slate-500">#{seatNo}</span>
                  {occupant ? (
                    <>
                      <div className="relative">
                        <Avatar
                          src={occupant.profile?.avatar_url}
                          name={occupant.profile?.display_name || 'Player'}
                          size="md"
                          vipLevel={occupant.profile?.vip_level ?? 0}
                          speaking={activeSpeakerIds.has(occupant.user_id) || (!occupant.is_muted && connectedVoice)}
                        />
                        <span
                          className={`absolute -bottom-1 -right-1 w-5 h-5 rounded-full flex items-center justify-center border border-obsidian-950 ${
                            occupant.is_muted ? 'bg-rose-500' : 'bg-emerald-500'
                          }`}
                        >
                          {occupant.is_muted ? <MicOff className="w-3 h-3 text-white" /> : <Mic className="w-3 h-3 text-white" />}
                        </span>
                      </div>
                      <div className="text-center w-full">
                        <p className="text-xs font-semibold truncate flex items-center justify-center gap-1">
                          {occupant.role === 'host' && <Crown className="w-3 h-3 text-brand-gold shrink-0" />}
                          {occupant.profile?.display_name || 'Player'}
                        </p>
                        <p className="text-[10px] uppercase text-slate-400">{occupant.role.replace('_', ' ')}</p>
                      </div>

                      {occupant.user_id !== user?.id && (
                        <div className="flex items-center flex-wrap justify-center gap-1 mt-0.5">
                          {canModerate && (
                            <>
                              <button
                                onClick={() => handleMuteParticipant(occupant.user_id, occupant.is_muted)}
                                className="p-1 rounded-md bg-obsidian-900 text-slate-300 hover:text-amber-300"
                                title="Mute/Unmute"
                              >
                                {occupant.is_muted ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                              </button>
                              <button
                                onClick={() => runRoomModAction('kick_participant', occupant.user_id, 'Removed by host/co-host/admin')}
                                className="p-1 rounded-md bg-rose-500/20 text-rose-300"
                                title="Remove from room"
                              >
                                <UserMinus className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => runRoomModAction('block_from_room', occupant.user_id, 'Blocked from rejoining room')}
                                className="p-1 rounded-md bg-rose-700/30 text-rose-200"
                                title="Block from rejoining"
                              >
                                <Ban className="w-3 h-3" />
                              </button>
                              {(isHost || isAdmin) && (
                                <>
                                  <button
                                    onClick={() =>
                                      runRoomModAction(
                                        occupant.role === 'listener' ? 'promote_speaker' : 'demote_speaker',
                                        occupant.user_id,
                                        occupant.role === 'listener' ? 'Promoted to speaker' : 'Demoted to listener',
                                      )
                                    }
                                    className="px-1.5 py-0.5 rounded-md bg-brand-cyan/15 text-brand-cyan text-[9px] font-bold"
                                    title={occupant.role === 'listener' ? 'Promote to speaker' : 'Demote to listener'}
                                  >
                                    {occupant.role === 'listener' ? '+Mic' : '-Mic'}
                                  </button>
                                  <button
                                    onClick={() => runRoomModAction('transfer_room_ownership', occupant.user_id, 'Transferred ownership')}
                                    className="p-1 rounded-md bg-amber-500/20 text-amber-300"
                                    title="Transfer room ownership"
                                  >
                                    <ArrowRightLeft className="w-3 h-3" />
                                  </button>
                                </>
                              )}
                            </>
                          )}
                          <button
                            onClick={() => setReportTargetId(occupant.user_id)}
                            className="p-1 rounded-md bg-obsidian-900 text-slate-400 hover:text-rose-300"
                            title="Report participant"
                          >
                            <Flag className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-slate-500">
                      <Mic className="w-5 h-5 opacity-40" />
                      <span className="text-[10px]">Open Seat</span>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-6 pt-4 border-t border-white/5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  onClick={toggleMute}
                  className={`px-4 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 border transition-all ${
                    isMuted ? 'bg-obsidian-900 border-white/15 text-slate-300' : 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                  }`}
                >
                  {isMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  {isMuted ? 'Unmute Mic' : 'Mic Live'}
                </button>
                <button
                  onClick={() => setSpeakerOn(!speakerOn)}
                  className="p-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-slate-300 hover:text-white"
                  aria-label="Toggle speaker"
                >
                  {speakerOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
              </div>
              <button
                onClick={() => setShowGiftTray(true)}
                className="px-5 py-2.5 rounded-xl bg-gold-gradient text-obsidian-950 text-xs font-bold shadow-glow-gold inline-flex items-center gap-2 hover:opacity-95"
              >
                <Gift className="w-4 h-4" /> Send Gift
              </button>
            </div>
          </section>

          {/* Listeners Panel (separate from Speaker Seats) */}
          <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Headphones className="w-4 h-4 text-brand-cyan" /> Listeners ({listeners.length + livekitOnlyListeners.length})
              </h2>
              <span className="text-[11px] text-slate-400">Host can promote listeners to speaker seats (+Mic)</span>
            </div>

            {listeners.length === 0 && livekitOnlyListeners.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">No listeners in the audience yet.</p>
            ) : (
              <div className="flex flex-wrap gap-2.5">
                {listeners.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-2xl bg-obsidian-900/80 border border-white/10"
                  >
                    <Avatar
                      src={l.profile?.avatar_url}
                      name={l.profile?.display_name || 'Listener'}
                      size="xs"
                      vipLevel={l.profile?.vip_level ?? 0}
                    />
                    <span className="text-xs font-medium text-white">
                      {l.profile?.display_name || l.profile?.username || 'Listener'}
                      {l.user_id === user?.id ? ' (You)' : ''}
                    </span>
                    {l.user_id !== user?.id && (
                      <div className="flex items-center gap-1 ml-1">
                        {(isHost || isAdmin) && (
                          <button
                            onClick={() => runRoomModAction('promote_speaker', l.user_id, 'Promoted to speaker')}
                            className="px-2 py-0.5 rounded-md bg-brand-cyan/20 text-brand-cyan text-[10px] font-bold hover:bg-brand-cyan/30"
                          >
                            +Mic
                          </button>
                        )}
                        {canModerate && (
                          <>
                            <button
                              onClick={() => runRoomModAction('kick_participant', l.user_id, 'Removed by moderator')}
                              className="p-1 rounded-md bg-rose-500/20 text-rose-300"
                              title="Remove"
                            >
                              <UserMinus className="w-3 h-3" />
                            </button>
                            <button
                              onClick={() => runRoomModAction('block_from_room', l.user_id, 'Blocked from room')}
                              className="p-1 rounded-md bg-rose-700/30 text-rose-200"
                              title="Block"
                            >
                              <Ban className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        <button
                          onClick={() => setReportTargetId(l.user_id)}
                          className="p-1 rounded-md bg-obsidian-800 text-slate-400 hover:text-rose-300"
                          title="Report"
                        >
                          <Flag className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {livekitOnlyListeners.map((lk) => (
                  <div
                    key={lk.identity}
                    className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-obsidian-900/80 border border-brand-cyan/30"
                  >
                    <Avatar name={lk.name} size="xs" />
                    <span className="text-xs font-medium text-cyan-200">{lk.name}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Live Text Chat */}
        <section className="glass-card rounded-3xl p-4 border border-white/10 flex flex-col h-[520px]">
          <h2 className="font-display text-sm font-bold uppercase tracking-wider text-slate-300 pb-3 border-b border-white/5">
            Live Room Chat
          </h2>
          <div className="flex-1 overflow-y-auto py-3 space-y-2.5 pr-1">
            {messages.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-8">No messages yet. Say hello to the squad!</p>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="rounded-xl bg-obsidian-900/70 px-3 py-2 text-xs">
                  <span className="font-semibold text-brand-cyan mr-1.5">{m.sender?.display_name || 'Player'}:</span>
                  <span className="text-slate-200">{m.content}</span>
                </div>
              ))
            )}
          </div>
          <form onSubmit={handleSendChat} className="pt-3 border-t border-white/5 flex gap-2">
            <input
              value={chatText}
              onChange={(e) => setChatText(e.target.value)}
              placeholder="Write a message…"
              maxLength={500}
              className="flex-1 px-3 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-xs focus:outline-none focus:border-brand-cyan"
            />
            <button type="submit" className="px-3.5 rounded-xl bg-brand-violet hover:bg-brand-purple text-white" aria-label="Send message">
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      </div>

      {/* Report Participant Modal */}
      {reportTargetId && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSubmitReport} className="w-full max-w-md glass-card rounded-3xl p-6 border border-rose-500/30 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg text-rose-200">Report Participant</h3>
              <button type="button" onClick={() => setReportTargetId(null)} className="p-1.5 rounded-lg bg-obsidian-900 text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <select
              value={reportCategory}
              onChange={(e) => setReportCategory(e.target.value as ReportCategory)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm"
            >
              {REPORT_CATEGORY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <textarea
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              rows={3}
              placeholder="Describe what happened (optional)…"
              className="w-full px-3.5 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm resize-none"
            />
            <button type="submit" className="w-full py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white">
              Submit Report to Admins
            </button>
          </form>
        </div>
      )}

      {/* Virtual Gift Tray Modal */}
      {showGiftTray && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-4">
          <div className="w-full max-w-lg glass-card rounded-3xl p-5 border border-brand-gold/30 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-lg">Send Virtual Gift</h3>
                <p className="text-xs text-slate-400">
                  Balance: {formatCoins((wallet?.free_coins ?? 0) + (wallet?.paid_coins ?? 0))} Coins (backend verified)
                </p>
              </div>
              <button onClick={() => setShowGiftTray(false)} className="p-2 rounded-xl bg-obsidian-900 text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 max-h-64 overflow-y-auto">
              {gifts.map((g) => (
                <button
                  key={g.id}
                  onClick={() => handleSendGift(g)}
                  className="rounded-2xl p-3 bg-obsidian-900/90 border border-white/10 hover:border-brand-gold/60 flex flex-col items-center gap-1.5"
                >
                  <GiftIcon iconKey={g.icon_key} className="w-7 h-7" />
                  <span className="text-[11px] font-semibold text-white truncate w-full text-center">{g.name}</span>
                  <span className="text-[10px] font-bold text-brand-gold">{g.coin_cost} Coins</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
