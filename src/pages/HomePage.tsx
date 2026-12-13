import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Search,
  Mic,
  Users,
  PlusCircle,
  Crown,
  Swords,
  Gift,
  Coins,
  Flame,
  Lock,
  ArrowRight,
  Radio,
} from 'lucide-react';
import { Avatar, VipBadge } from '@/components/ui/Avatar';
import { useAuth } from '@/contexts/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getDiscoveryAccessState, ROOM_WITH_HOST_SELECT } from '@/lib/room-queries';
import { formatCoins } from '@/lib/utils';
import type { Profile, Room } from '@/types/database';

export function HomePage() {
  const { user, profile, wallet, loading: authLoading } = useAuth();
  const [search, setSearch] = useState('');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const navigate = useNavigate();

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
      setOnlineUsers([]);
      setLoadError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const fetchDashboard = async () => {
      setLoading(true);
      setLoadError(null);
      const [roomsRes, usersRes] = await Promise.all([
        supabase
          .from('rooms')
          .select(ROOM_WITH_HOST_SELECT)
          .eq('status', 'live')
          .neq('visibility', 'private')
          .order('is_trending', { ascending: false })
          .order('participant_count', { ascending: false })
          .limit(12),
        supabase
          .from('profiles')
          .select('id, username, display_name, avatar_url, vip_level, status, last_seen_at')
          .eq('status', 'online')
          .limit(12),
      ]);
      if (cancelled) return;
      if (roomsRes.error) {
        setLoadError(`Failed to load live rooms: ${roomsRes.error.message}`);
      } else if (roomsRes.data) {
        setRooms((roomsRes.data as unknown) as Room[]);
      }
      if (usersRes.error) {
        setLoadError((prev) => prev || `Failed to load online players: ${usersRes.error.message}`);
      } else if (usersRes.data) {
        setOnlineUsers(usersRes.data as Profile[]);
      }
      setLoading(false);
    };
    fetchDashboard();
    return () => {
      cancelled = true;
    };
  }, [discoveryState]);

  const totalCoins = (wallet?.free_coins ?? 0) + (wallet?.paid_coins ?? 0);
  const filteredRooms = search.trim()
    ? rooms.filter(
        (r) =>
          r.title.toLowerCase().includes(search.toLowerCase()) ||
          r.category.toLowerCase().includes(search.toLowerCase()),
      )
    : rooms;
  const trendingRooms = filteredRooms.filter((r) => r.is_trending);

  return (
    <div className="space-y-6">
      {/* Welcome Hero Card */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative overflow-hidden rounded-3xl p-6 sm:p-8 glass-card border border-brand-violet/25 shadow-glow"
      >
        <div className="absolute -top-24 -right-24 w-64 h-64 bg-brand-violet/25 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 left-12 w-56 h-56 bg-brand-cyan/15 rounded-full blur-3xl pointer-events-none" />

        <div className="relative flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <Avatar
              src={profile?.avatar_url}
              name={profile?.display_name || user?.email || 'Welcome Player'}
              size="lg"
              vipLevel={profile?.vip_level ?? 0}
              status={user ? 'online' : undefined}
            />
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
                  {profile ? `Welcome, ${profile.display_name}` : 'Welcome to Welcome_game'}
                </h1>
                {profile && profile.vip_level > 0 && <VipBadge level={profile.vip_level} />}
              </div>
              <p className="text-sm text-slate-300 mt-1 max-w-xl">
                Jump into 12-seat live voice rooms, send animated virtual gifts, battle hosts in PK arenas, and climb the weekly rankings.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="px-4 py-2.5 rounded-2xl bg-obsidian-900/80 border border-brand-gold/30 flex items-center gap-2.5">
              <Coins className="w-5 h-5 text-brand-gold" />
              <div>
                <p className="text-[10px] uppercase tracking-wider text-slate-400">Balance</p>
                <p className="text-sm font-bold text-amber-200">{formatCoins(totalCoins)} Coins</p>
              </div>
            </div>
            <Link
              to="/create-room"
              className="px-5 py-3 rounded-2xl bg-brand-gradient text-sm font-semibold shadow-glow hover:opacity-95 transition-opacity inline-flex items-center gap-2"
            >
              <PlusCircle className="w-4 h-4" />
              Create Room
            </Link>
          </div>
        </div>

        {/* Search Bar */}
        <div className="relative mt-6 max-w-xl">
          <Search className="w-4 h-4 text-slate-400 absolute left-4 top-3.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && search.trim()) navigate(`/discover?q=${encodeURIComponent(search.trim())}`);
            }}
            placeholder="Search live voice rooms, categories, or games…"
            className="w-full pl-11 pr-4 py-3 rounded-2xl bg-obsidian-950/75 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-cyan transition-colors"
          />
        </div>
      </motion.section>

      {/* Quick Actions */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { to: '/rewards', label: 'Daily Rewards', sub: 'Claim free coins', icon: Gift, accent: 'from-emerald-500/20 to-teal-500/5 border-emerald-500/25 text-emerald-300' },
          { to: '/pk-battles', label: 'PK Battles', sub: '2-host live duels', icon: Swords, accent: 'from-rose-500/20 to-orange-500/5 border-rose-500/25 text-rose-300' },
          { to: '/vip', label: 'VIP Club', sub: 'Levels 1–5 perks', icon: Crown, accent: 'from-amber-500/20 to-yellow-500/5 border-amber-500/25 text-amber-300' },
          { to: '/wallet', label: 'Coin Store', sub: 'Top up securely', icon: Coins, accent: 'from-violet-500/20 to-cyan-500/5 border-violet-500/25 text-violet-300' },
        ].map(({ to, label, sub, icon: Icon, accent }) => (
          <Link
            key={to}
            to={to}
            className={`rounded-2xl p-4 bg-gradient-to-br border transition-transform hover:-translate-y-0.5 ${accent}`}
          >
            <Icon className="w-6 h-6 mb-2.5" />
            <p className="text-sm font-semibold text-white">{label}</p>
            <p className="text-xs text-slate-400 mt-0.5">{sub}</p>
          </Link>
        ))}
      </section>

      {/* Trending & Popular Rooms */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Flame className="w-5 h-5 text-brand-amber" />
            <h2 className="font-display text-lg font-bold">
              {trendingRooms.length > 0 ? 'Trending Voice Rooms' : 'Live Voice Rooms'}
            </h2>
          </div>
          <Link to="/discover" className="text-xs font-semibold text-brand-cyan hover:underline inline-flex items-center gap-1">
            Explore all <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {loadError && (
          <div className="rounded-2xl p-4 bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
            {loadError}
          </div>
        )}

        {loading ? (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-44 rounded-3xl bg-obsidian-900/60 border border-white/5 animate-pulse" />
            ))}
          </div>
        ) : discoveryState === 'requires_auth' ? (
          <div className="rounded-3xl p-8 glass-card border border-brand-violet/25 text-center space-y-3">
            <Lock className="w-10 h-10 text-brand-cyan mx-auto opacity-90" />
            <h3 className="font-display text-lg font-semibold">Sign In to Explore Rooms</h3>
            <p className="text-sm text-slate-400 max-w-md mx-auto">
              Sign in or create an account to browse live 12-seat voice rooms, chat with friends, and join audio arenas.
            </p>
            <Link
              to="/auth"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow"
            >
              Sign In to Explore Rooms <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        ) : filteredRooms.length === 0 ? (
          <div className="rounded-3xl p-8 glass-card border border-white/10 text-center space-y-3">
            <Radio className="w-10 h-10 text-brand-violet mx-auto opacity-80" />
            <h3 className="font-display text-lg font-semibold">No live rooms right now</h3>
            <p className="text-sm text-slate-400 max-w-md mx-auto">
              {isSupabaseConfigured
                ? 'Be the first host to launch a 12-seat voice room and invite friends!'
                : 'Connect your Supabase and LiveKit keys in .env.local to host and join real live voice rooms.'}
            </p>
            <Link
              to="/create-room"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow"
            >
              <Mic className="w-4 h-4" /> Start a Voice Room
            </Link>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredRooms.map((room) => (
              <Link
                key={room.id}
                to={`/room/${room.id}`}
                className="group rounded-3xl p-5 glass-card border border-white/10 hover:border-brand-violet/50 transition-all flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold uppercase tracking-wide bg-brand-violet/20 text-violet-200 border border-brand-violet/30">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      {room.category.replace('_', ' ')}
                    </span>
                    <div className="flex items-center gap-1.5 text-xs text-slate-300">
                      {room.visibility === 'password' && <Lock className="w-3.5 h-3.5 text-amber-400" />}
                      <Users className="w-3.5 h-3.5 text-brand-cyan" />
                      <span>
                        {room.participant_count}/{room.max_participants}
                      </span>
                    </div>
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-base group-hover:text-brand-cyan transition-colors line-clamp-1">
                      {room.title}
                    </h3>
                    <p className="text-xs text-slate-400 line-clamp-2 mt-1">
                      {room.description || room.announcement}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 pt-3 border-t border-white/5">
                  <Avatar
                    src={room.host?.avatar_url}
                    name={room.host?.display_name || 'Host'}
                    size="xs"
                    vipLevel={room.host?.vip_level ?? 0}
                  />
                  <span className="text-xs text-slate-300 truncate">{room.host?.display_name || 'Host'}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* Online Users Strip */}
      <section className="space-y-3">
        <h2 className="font-display text-lg font-bold">Online Players</h2>
        {discoveryState === 'requires_auth' ? (
          <div className="rounded-2xl p-4 glass-card border border-white/5 text-xs text-slate-400 flex items-center justify-between gap-3">
            <span>Sign in to see online players and connect with friends.</span>
            <Link to="/auth" className="text-brand-cyan font-semibold hover:underline shrink-0">
              Sign In
            </Link>
          </div>
        ) : onlineUsers.length === 0 ? (
          <div className="rounded-2xl p-4 glass-card border border-white/5 text-xs text-slate-400">
            Online players will appear here in real time once Supabase is connected and users are active.
          </div>
        ) : (
          <div className="flex gap-4 overflow-x-auto pb-2">
            {onlineUsers.map((p) => (
              <Link
                key={p.id}
                to={`/profile/${p.id}`}
                className="flex flex-col items-center gap-1.5 shrink-0 w-16 group"
              >
                <Avatar src={p.avatar_url} name={p.display_name} size="md" vipLevel={p.vip_level} status="online" />
                <span className="text-[11px] text-slate-300 truncate w-full text-center group-hover:text-white">
                  {p.display_name}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
