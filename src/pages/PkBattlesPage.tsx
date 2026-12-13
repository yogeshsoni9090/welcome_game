import { useEffect, useState } from 'react';
import { Swords, Timer, Trophy } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { PkBattle } from '@/types/database';

export function PkBattlesPage() {
  const [battles, setBattles] = useState<PkBattle[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }
    supabase
      .from('pk_battles')
      .select(
        '*, host_a:profiles!pk_battles_host_a_id_fkey(id, username, display_name, avatar_url, vip_level), host_b:profiles!pk_battles_host_b_id_fkey(id, username, display_name, avatar_url, vip_level)',
      )
      .order('created_at', { ascending: false })
      .limit(20)
      .then(({ data }) => {
        if (data) setBattles(data as PkBattle[]);
        setLoading(false);
      });
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <Swords className="w-6 h-6 text-rose-400" /> PK Battle Arena
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Two-host live battles powered by backend-verified gift scoring, countdown timers, and automatic winner announcements.
        </p>
      </div>

      {loading ? (
        <div className="h-44 rounded-3xl bg-obsidian-900/60 border border-white/5 animate-pulse" />
      ) : battles.length === 0 ? (
        <div className="rounded-3xl p-10 glass-card border border-white/10 text-center space-y-2">
          <Swords className="w-10 h-10 text-rose-400/70 mx-auto" />
          <h2 className="font-display text-lg font-bold">No active PK battles right now</h2>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {isSupabaseConfigured
              ? 'Host a voice room and invite another host to launch a timed PK battle.'
              : 'Connect Supabase to track live PK battle invitations, gift scores, and battle history.'}
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {battles.map((b) => {
            const total = Math.max(1, b.host_a_score + b.host_b_score);
            const pctA = Math.round((b.host_a_score / total) * 100);
            return (
              <div key={b.id} className="rounded-3xl p-5 glass-card border border-rose-500/20 space-y-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-bold uppercase tracking-wider">
                    {b.status}
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-400">
                    <Timer className="w-3.5 h-3.5" /> {Math.round(b.duration_seconds / 60)}m match
                  </span>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <div className="flex flex-col items-center gap-1.5 flex-1">
                    <Avatar src={b.host_a?.avatar_url} name={b.host_a?.display_name || 'Host A'} size="md" vipLevel={b.host_a?.vip_level} />
                    <p className="text-xs font-semibold truncate">{b.host_a?.display_name || 'Host A'}</p>
                    <p className="text-sm font-bold text-brand-cyan">{b.host_a_score}</p>
                  </div>
                  <span className="font-display text-lg font-bold text-rose-400">VS</span>
                  <div className="flex flex-col items-center gap-1.5 flex-1">
                    <Avatar src={b.host_b?.avatar_url} name={b.host_b?.display_name || 'Host B'} size="md" vipLevel={b.host_b?.vip_level} />
                    <p className="text-xs font-semibold truncate">{b.host_b?.display_name || 'Host B'}</p>
                    <p className="text-sm font-bold text-brand-amber">{b.host_b_score}</p>
                  </div>
                </div>

                <div className="h-2.5 rounded-full bg-obsidian-900 overflow-hidden flex">
                  <div className="bg-brand-cyan transition-all" style={{ width: `${pctA}%` }} />
                  <div className="bg-brand-amber transition-all flex-1" />
                </div>

                {b.winner_id && (
                  <p className="text-xs text-center text-emerald-300 inline-flex items-center justify-center gap-1 w-full">
                    <Trophy className="w-3.5 h-3.5" /> Winner declared by server
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
