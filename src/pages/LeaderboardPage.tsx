import { useEffect, useState } from 'react';
import { Trophy, Sparkles, Gift } from 'lucide-react';
import { Avatar, VipBadge } from '@/components/ui/Avatar';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatCoins } from '@/lib/utils';
import type { LeaderboardEntry } from '@/types/database';

export function LeaderboardPage() {
  const [tab, setTab] = useState<'xp' | 'contributors' | 'gifts'>('xp');
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }
    const load = async () => {
      setLoading(true);
      const orderCol = tab === 'xp' ? 'xp' : tab === 'contributors' ? 'coins_spent_total' : 'gifts_sent_count';
      const { data } = await supabase
        .from('user_levels')
        .select('*, profile:profiles(id, username, display_name, avatar_url, vip_level)')
        .order(orderCol, { ascending: false })
        .limit(25);
      setEntries((data as LeaderboardEntry[]) || []);
      setLoading(false);
    };
    load();
  }, [tab]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <Trophy className="w-6 h-6 text-brand-gold" /> Rankings &amp; Leaderboards
        </h1>
        <p className="text-sm text-slate-400 mt-1">Top players ranked by XP, coins contributed, and virtual gifts sent.</p>
      </div>

      <div className="flex gap-2 flex-wrap">
        {([
          ['xp', 'Top Levels & XP', Sparkles],
          ['contributors', 'Top Contributors', Trophy],
          ['gifts', 'Top Gift Senders', Gift],
        ] as const).map(([key, label, Icon]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-4 py-2 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-all ${
              tab === key ? 'bg-gold-gradient text-obsidian-950 border-transparent shadow-glow-gold' : 'bg-obsidian-900 text-slate-300 border-white/10'
            }`}
          >
            <Icon className="w-3.5 h-3.5" /> {label}
          </button>
        ))}
      </div>

      <div className="glass-card rounded-3xl p-4 border border-white/10">
        {loading ? (
          <div className="h-40 animate-pulse bg-obsidian-900/50 rounded-2xl" />
        ) : entries.length === 0 ? (
          <p className="text-xs text-slate-400 py-10 text-center">
            {isSupabaseConfigured ? 'Rankings will populate as players earn XP and send gifts.' : 'Connect Supabase to view live leaderboards.'}
          </p>
        ) : (
          <div className="divide-y divide-white/5">
            {entries.map((e, i) => (
              <div key={e.user_id} className="py-3.5 px-2 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 text-center font-display font-bold text-sm text-slate-400">#{i + 1}</span>
                  <Avatar src={e.profile?.avatar_url} name={e.profile?.display_name || 'Player'} size="sm" vipLevel={e.profile?.vip_level} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold truncate">{e.profile?.display_name || 'Player'}</p>
                      {e.profile && e.profile.vip_level > 0 && <VipBadge level={e.profile.vip_level} />}
                    </div>
                    <p className="text-[11px] text-slate-400">Level {e.level}</p>
                  </div>
                </div>
                <span className="font-display font-bold text-sm text-amber-200 whitespace-nowrap">
                  {tab === 'xp' && `${formatCoins(e.xp)} XP`}
                  {tab === 'contributors' && `${formatCoins(e.coins_spent_total)} Coins`}
                  {tab === 'gifts' && `${e.gifts_sent_count} Gifts`}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
