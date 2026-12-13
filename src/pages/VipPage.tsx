import { useEffect, useState } from 'react';
import { Crown, Check, Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { DEFAULT_VIP_TIERS } from '@/lib/constants';
import { formatInrFromPaise, isAndroidPlayApp } from '@/lib/utils';
import type { VipTier } from '@/types/database';

export function VipPage() {
  const { profile } = useAuth();
  const { pushToast } = useToast();
  const [tiers, setTiers] = useState<VipTier[]>(DEFAULT_VIP_TIERS);
  const androidApp = isAndroidPlayApp();

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    supabase.from('vip_tiers').select('*').eq('is_active', true).order('level').then(({ data }) => {
      if (data && data.length > 0) setTiers(data as VipTier[]);
    });
  }, []);

  const handleSubscribe = (tier: VipTier) => {
    pushToast(
      'info',
      androidApp ? 'Google Play Subscription Ready' : 'VIP Checkout Ready',
      androidApp
        ? `Subscribe to ${tier.name} via Google Play (${tier.google_play_product_id}).`
        : `Configure Razorpay / Google Play credentials to activate live ${tier.name} billing.`,
    );
  };

  return (
    <div className="space-y-6">
      <div className="text-center max-w-2xl mx-auto">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs font-bold uppercase tracking-wider mb-3">
          <Crown className="w-3.5 h-3.5" /> Exclusive Membership
        </span>
        <h1 className="font-display text-3xl font-bold text-gold">Welcome_game VIP Club</h1>
        <p className="text-sm text-slate-400 mt-2">
          Unlock animated avatar frames, exclusive luxury gifts, room decorations, and bonus event rewards across VIP Levels 1–5.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {tiers.map((tier) => {
          const isCurrent = profile?.vip_level === tier.level;
          return (
            <div
              key={tier.level}
              className="rounded-3xl p-6 glass-card border border-white/10 hover:border-brand-gold/40 flex flex-col justify-between gap-5 transition-all"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span
                    className="w-11 h-11 rounded-2xl flex items-center justify-center border border-white/10"
                    style={{ backgroundColor: `${tier.badge_color}22`, color: tier.badge_color }}
                  >
                    <Crown className="w-6 h-6" />
                  </span>
                  {isCurrent && (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold uppercase">
                      Active
                    </span>
                  )}
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold">{tier.name}</h2>
                  <p className="font-display text-2xl font-bold text-amber-200 mt-1">
                    {formatInrFromPaise(tier.monthly_price_inr_paise)}
                    <span className="text-xs font-normal text-slate-400"> / month</span>
                  </p>
                </div>
                <ul className="space-y-2 pt-2">
                  {tier.perks.map((perk) => (
                    <li key={perk} className="flex items-start gap-2 text-xs text-slate-300">
                      <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>{perk}</span>
                    </li>
                  ))}
                  <li className="flex items-start gap-2 text-xs text-amber-200">
                    <Sparkles className="w-4 h-4 text-brand-gold shrink-0" />
                    <span>+{tier.coin_bonus_percent}% bonus free coins on events</span>
                  </li>
                </ul>
              </div>

              <button
                onClick={() => handleSubscribe(tier)}
                className="w-full py-3 rounded-xl bg-gold-gradient text-obsidian-950 text-xs font-bold shadow-glow-gold hover:opacity-95 transition-opacity"
              >
                {isCurrent ? 'Manage Membership' : `Unlock VIP ${tier.level}`}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
