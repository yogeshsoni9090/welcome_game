import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search, Users, Lock, PlusCircle, Compass } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { useAuth } from '@/contexts/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getDiscoveryAccessState, ROOM_WITH_HOST_SELECT } from '@/lib/room-queries';
import type { Room, RoomCategory } from '@/types/database';

const CATEGORIES: { id: 'all' | RoomCategory; label: string }[] = [
  { id: 'all', label: 'All Rooms' },
  { id: 'social', label: 'Social' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'pk_battle', label: 'PK Battle' },
  { id: 'music', label: 'Music' },
  { id: 'chill', label: 'Chill' },
  { id: 'trivia', label: 'Trivia' },
];

export function DiscoverPage() {
  const { user, loading: authLoading } = useAuth();
  const [params] = useSearchParams();
  const [category, setCategory] = useState<'all' | RoomCategory>('all');
  const [query, setQuery] = useState(params.get('q') || '');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const discoveryState = getDiscoveryAccessState({
    isSupabaseConfigured,
    authLoading,
    userId: user?.id,
  });

  useEffect(() => {
    if (discoveryState === 'loading') {
      setLoading(true);
      return;
    }
    if (discoveryState !== 'ready') {
      setRooms([]);
      setLoadError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      let req = supabase
        .from('rooms')
        .select(ROOM_WITH_HOST_SELECT)
        .eq('status', 'live')
        .neq('visibility', 'private')
        .order('participant_count', { ascending: false });
      if (category !== 'all') req = req.eq('category', category);
      const { data, error } = await req;
      if (cancelled) return;
      if (error) {
        setLoadError(`Failed to load rooms: ${error.message}`);
        setRooms([]);
      } else {
        setRooms(((data as unknown) as Room[]) || []);
      }
      setLoading(false);
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [category, discoveryState]);

  const filtered = query.trim()
    ? rooms.filter((r) => r.title.toLowerCase().includes(query.toLowerCase()) || r.description.toLowerCase().includes(query.toLowerCase()))
    : rooms;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Compass className="w-6 h-6 text-brand-cyan" /> Discover Rooms
          </h1>
          <p className="text-sm text-slate-400 mt-1">Browse public &amp; password-protected 12-seat voice arenas.</p>
        </div>
        <Link
          to="/create-room"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow"
        >
          <PlusCircle className="w-4 h-4" /> Create Room
        </Link>
      </div>

      <div className="relative max-w-lg">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by room name or topic…"
          className="w-full pl-10 pr-4 py-3 rounded-2xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-cyan"
        />
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            onClick={() => setCategory(c.id)}
            className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap border transition-all ${
              category === c.id
                ? 'bg-brand-violet text-white border-brand-violet shadow-glow'
                : 'bg-obsidian-900 text-slate-400 border-white/10 hover:text-white'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div className="rounded-2xl p-4 bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-40 rounded-3xl bg-obsidian-900/60 border border-white/5 animate-pulse" />
          ))}
        </div>
      ) : discoveryState === 'requires_auth' ? (
        <div className="rounded-3xl p-10 glass-card border border-brand-violet/25 text-center space-y-3">
          <Lock className="w-10 h-10 text-brand-cyan mx-auto opacity-90" />
          <p className="font-display font-semibold text-lg">Sign In to Explore Rooms</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Create an account or sign in to browse live public &amp; password-protected voice rooms.
          </p>
          <Link
            to="/auth"
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-brand-gradient text-xs font-semibold text-white shadow-glow"
          >
            Sign In to Explore Rooms
          </Link>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-3xl p-10 glass-card border border-white/10 text-center space-y-2">
          <p className="font-display font-semibold text-base">No matching live rooms</p>
          <p className="text-xs text-slate-400">
            {isSupabaseConfigured ? 'Try another category or start your own room.' : 'Connect Supabase to browse live rooms.'}
          </p>
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((room) => (
            <Link
              key={room.id}
              to={`/room/${room.id}`}
              className="rounded-3xl p-5 glass-card border border-white/10 hover:border-brand-cyan/40 transition-all flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-brand-cyan/15 text-brand-cyan uppercase font-semibold tracking-wider text-[10px]">
                    {room.category.replace('_', ' ')}
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-300">
                    {room.visibility === 'password' && <Lock className="w-3.5 h-3.5 text-amber-400" />}
                    <Users className="w-3.5 h-3.5" /> {room.participant_count}/{room.max_participants}
                  </span>
                </div>
                <h3 className="font-display font-bold text-base line-clamp-1">{room.title}</h3>
                <p className="text-xs text-slate-400 line-clamp-2 mt-1">{room.description || room.announcement}</p>
              </div>
              <div className="flex items-center gap-2 pt-3 border-t border-white/5">
                <Avatar src={room.host?.avatar_url} name={room.host?.display_name || 'Host'} size="xs" vipLevel={room.host?.vip_level} />
                <span className="text-xs text-slate-300">{room.host?.display_name || 'Host'}</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
