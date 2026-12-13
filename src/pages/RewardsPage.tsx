import { useEffect, useState } from 'react';
import { Gift, Calendar, Sparkles, CheckCircle2, Flame } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { DAILY_STREAK_REWARDS } from '@/lib/constants';
import { timeAgo } from '@/lib/utils';

interface RewardRow {
  id: string;
  reward_type: string;
  reward_key: string;
  coins_awarded: number;
  xp_awarded: number;
  streak_day: number;
  claim_date: string;
  created_at: string;
}

export function RewardsPage() {
  const { user, refreshWallet, refreshProfile } = useAuth();
  const { pushToast } = useToast();
  const [history, setHistory] = useState<RewardRow[]>([]);
  const [claiming, setClaiming] = useState(false);

  const loadHistory = async () => {
    if (!user || !isSupabaseConfigured) return;
    const { data } = await supabase
      .from('user_rewards')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(15);
    if (data) setHistory(data as RewardRow[]);
  };

  useEffect(() => {
    loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const todayStr = new Date().toISOString().slice(0, 10);
  const claimedToday = history.some((h) => h.reward_type === 'daily_login' && h.claim_date === todayStr);

  const handleClaim = async () => {
    if (!user || !isSupabaseConfigured) {
      pushToast('info', 'Backend required', 'Sign in with Supabase connected to claim verified daily rewards.');
      return;
    }
    setClaiming(true);
    try {
      const { data, error } = await supabase.rpc('claim_daily_reward');
      if (error) throw error;
      pushToast(
        'success',
        `Day ${data.streak_day} Reward Claimed!`,
        `+${data.coins_awarded} Free Coins and +${data.xp_awarded} XP added.`,
      );
      await Promise.all([refreshWallet(), refreshProfile(), loadHistory()]);
    } catch (err) {
      pushToast('error', 'Cannot Claim Reward', (err as Error).message);
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <Gift className="w-6 h-6 text-emerald-400" /> Daily Rewards &amp; Missions
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Build your 7-day login streak to earn Free Coins and XP. All claims are duplicate-protected by the database.
        </p>
      </div>

      {/* 7-Day Streak */}
      <section className="glass-card rounded-3xl p-6 border border-emerald-500/20 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <Flame className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h2 className="font-display font-bold text-lg">7-Day Login Streak</h2>
              <p className="text-xs text-slate-400">One claim per day, verified by PostgreSQL UNIQUE constraint.</p>
            </div>
          </div>
          <button
            onClick={handleClaim}
            disabled={claiming || claimedToday}
            className="px-5 py-3 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow hover:opacity-95 disabled:opacity-50 inline-flex items-center gap-2"
          >
            {claimedToday ? (
              <>
                <CheckCircle2 className="w-4 h-4" /> Claimed Today
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" /> {claiming ? 'Claiming…' : 'Claim Daily Bonus'}
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {DAILY_STREAK_REWARDS.map((r) => (
            <div
              key={r.day}
              className="rounded-2xl p-3 bg-obsidian-900/90 border border-white/10 text-center space-y-1"
            >
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Day {r.day}</p>
              <p className="font-display text-lg font-bold text-emerald-300">+{r.coins}</p>
              <p className="text-[10px] text-amber-300/90">+{r.xp} XP</p>
            </div>
          ))}
        </div>
      </section>

      {/* Reward History */}
      <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-3">
        <h2 className="font-display text-base font-bold flex items-center gap-2">
          <Calendar className="w-4 h-4 text-brand-cyan" /> Claim History
        </h2>
        {history.length === 0 ? (
          <p className="text-xs text-slate-400 py-6 text-center">No rewards claimed yet.</p>
        ) : (
          <div className="divide-y divide-white/5">
            {history.map((h) => (
              <div key={h.id} className="py-3 flex items-center justify-between text-xs">
                <div>
                  <p className="font-semibold text-white">
                    {h.reward_type.replace('_', ' ')} (Day {h.streak_day})
                  </p>
                  <p className="text-slate-400">{timeAgo(h.created_at)}</p>
                </div>
                <span className="font-bold text-emerald-400">
                  +{h.coins_awarded} Coins · +{h.xp_awarded} XP
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
