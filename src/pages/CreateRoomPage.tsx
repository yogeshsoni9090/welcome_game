import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Mic, Lock, Globe, EyeOff, Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { createRoomSchema } from '@/lib/validation';
import type { RoomCategory, RoomVisibility } from '@/types/database';

export function CreateRoomPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [announcement, setAnnouncement] = useState('Welcome! Be respectful and enjoy the voice chat.');
  const [category, setCategory] = useState<RoomCategory>('social');
  const [visibility, setVisibility] = useState<RoomVisibility>('public');
  const [password, setPassword] = useState('');
  const [maxParticipants, setMaxParticipants] = useState(12);
  const [theme, setTheme] = useState<'violet' | 'cyan' | 'gold' | 'rose' | 'emerald'>('violet');
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      pushToast('info', 'Sign in required', 'Please sign in before creating a voice room.');
      navigate('/auth');
      return;
    }
    const parsed = createRoomSchema.safeParse({
      title,
      description,
      announcement,
      category,
      visibility,
      password: visibility === 'password' ? password : undefined,
      maxParticipants,
      theme,
    });
    if (!parsed.success) {
      pushToast('error', 'Check room details', parsed.error.issues[0].message);
      return;
    }
    if (visibility === 'password' && password.length < 4) {
      pushToast('error', 'Password too short', 'Room password must be at least 4 characters.');
      return;
    }
    if (!isSupabaseConfigured) {
      pushToast('error', 'Backend required', 'Connect Supabase in .env.local to create live voice rooms.');
      return;
    }

    setSubmitting(true);
    try {
      const { data, error } = await supabase
        .from('rooms')
        .insert({
          host_id: user.id,
          title: parsed.data.title,
          description: parsed.data.description,
          announcement: parsed.data.announcement,
          category: parsed.data.category,
          visibility: parsed.data.visibility,
          password_hash: visibility === 'password' ? password.trim() : null,
          max_participants: Math.min(12, parsed.data.maxParticipants),
          theme: parsed.data.theme,
        })
        .select('id')
        .single();

      if (error || !data) throw error || new Error('Could not create room');

      // Admit host strictly via server-side race-safe RPC (never direct room_participants INSERT)
      const { error: admitErr } = await supabase.rpc('verify_and_admit_room_participant', {
        p_room_id: data.id,
        p_password: null,
      });
      if (admitErr) throw admitErr;

      pushToast('success', 'Room is live!', 'Entering your 12-seat voice arena.');
      navigate(`/room/${data.id}`);
    } catch (err) {
      pushToast('error', 'Failed to create room', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <Mic className="w-6 h-6 text-brand-violet" /> Create Voice Room
        </h1>
        <p className="text-sm text-slate-400 mt-1">Launch a secure LiveKit room with up to 12 participant seats.</p>
      </div>

      <form onSubmit={handleCreate} className="glass-card rounded-3xl p-6 space-y-5 border border-white/10">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Room Title</label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Late Night Squad Lobby"
            maxLength={80}
            required
            className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet"
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as RoomCategory)}
              className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet"
            >
              <option value="social">Social</option>
              <option value="gaming">Gaming</option>
              <option value="pk_battle">PK Battle</option>
              <option value="music">Music</option>
              <option value="chill">Chill</option>
              <option value="trivia">Trivia</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
              Max Participants ({maxParticipants} seats)
            </label>
            <input
              type="range"
              min={2}
              max={12}
              value={maxParticipants}
              onChange={(e) => setMaxParticipants(Number(e.target.value))}
              className="w-full accent-brand-violet mt-3"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Visibility</label>
          <div className="grid grid-cols-3 gap-2">
            {([
              ['public', 'Public', Globe],
              ['password', 'Password', Lock],
              ['private', 'Private', EyeOff],
            ] as [RoomVisibility, string, any][]).map(([val, label, Icon]) => (
              <button
                key={val}
                type="button"
                onClick={() => setVisibility(val)}
                className={`py-2.5 rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition-all ${
                  visibility === val
                    ? 'bg-brand-violet/25 border-brand-violet text-white'
                    : 'bg-obsidian-900 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>
        </div>

        {visibility === 'password' && (
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Room Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 4 characters"
              className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-amber"
              required
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={400}
            placeholder="Tell players what this room is about…"
            className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet resize-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Room Announcement</label>
          <input
            value={announcement}
            onChange={(e) => setAnnouncement(e.target.value)}
            maxLength={300}
            className="w-full px-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Room Theme</label>
          <div className="flex gap-2">
            {([
              ['violet', 'bg-violet-500'],
              ['cyan', 'bg-cyan-400'],
              ['gold', 'bg-amber-400'],
              ['rose', 'bg-rose-500'],
              ['emerald', 'bg-emerald-500'],
            ] as const).map(([t, cls]) => (
              <button
                key={t}
                type="button"
                onClick={() => setTheme(t)}
                className={`w-8 h-8 rounded-full ${cls} transition-transform ${
                  theme === t ? 'ring-2 ring-white scale-110' : 'opacity-60 hover:opacity-100'
                }`}
                aria-label={`${t} theme`}
              />
            ))}
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow hover:opacity-95 transition-opacity inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          <Sparkles className="w-4 h-4" />
          {submitting ? 'Creating Room…' : 'Go Live Now'}
        </button>
      </form>
    </div>
  );
}
