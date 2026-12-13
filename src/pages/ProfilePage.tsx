import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LogOut, Save, Sparkles, Coins, LogIn } from 'lucide-react';
import { Avatar, VipBadge } from '@/components/ui/Avatar';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatCoins } from '@/lib/utils';

export function ProfilePage() {
  const { user, profile, wallet, userLevel, userXp, signOut, refreshProfile } = useAuth();
  const { pushToast } = useToast();
  const [displayName, setDisplayName] = useState(profile?.display_name || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url || '');
  const [saving, setSaving] = useState(false);

  if (!user) {
    return (
      <div className="max-w-lg mx-auto py-16 text-center glass-card rounded-3xl p-8 border border-white/10 space-y-4">
        <Avatar name="Guest" size="xl" className="mx-auto" />
        <h1 className="font-display text-2xl font-bold">Your Player Profile</h1>
        <p className="text-sm text-slate-400">Sign in to customize your avatar, bio, unique username, and track your XP level.</p>
        <Link to="/auth" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow">
          <LogIn className="w-4 h-4" /> Sign In / Create Account
        </Link>
      </div>
    );
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSupabaseConfigured) return;
    setSaving(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({
          display_name: displayName.trim() || profile?.display_name,
          bio: bio.trim(),
          avatar_url: avatarUrl.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);
      if (error) throw error;
      await refreshProfile();
      pushToast('success', 'Profile updated', 'Your changes have been saved.');
    } catch (err) {
      pushToast('error', 'Update failed', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="glass-card rounded-3xl p-6 border border-brand-violet/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar src={profile?.avatar_url} name={profile?.display_name || 'Player'} size="xl" vipLevel={profile?.vip_level} status="online" />
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-display text-2xl font-bold">{profile?.display_name || 'Player'}</h1>
              {profile && profile.vip_level > 0 && <VipBadge level={profile.vip_level} />}
            </div>
            <p className="text-sm text-slate-400">@{profile?.username}</p>
            <div className="flex items-center gap-3 mt-2 text-xs">
              <span className="inline-flex items-center gap-1 text-brand-cyan font-semibold">
                <Sparkles className="w-3.5 h-3.5" /> Level {userLevel} ({formatCoins(userXp)} XP)
              </span>
              <span className="inline-flex items-center gap-1 text-amber-200 font-semibold">
                <Coins className="w-3.5 h-3.5 text-brand-gold" /> {formatCoins((wallet?.free_coins ?? 0) + (wallet?.paid_coins ?? 0))}
              </span>
            </div>
          </div>
        </div>
        <button
          onClick={() => signOut()}
          className="px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/30 text-xs font-semibold inline-flex items-center gap-1.5 self-start"
        >
          <LogOut className="w-4 h-4" /> Logout
        </button>
      </div>

      <form onSubmit={handleSave} className="glass-card rounded-3xl p-6 border border-white/10 space-y-4">
        <h2 className="font-display font-bold text-base">Edit Profile</h2>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">Display Name</label>
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={40}
            className="w-full px-4 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">Profile Photo URL</label>
          <input
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
            placeholder="https://…"
            className="w-full px-4 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">Bio</label>
          <textarea
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            rows={3}
            maxLength={240}
            placeholder="Share your favorite games or voice room vibes…"
            className="w-full px-4 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-violet resize-none"
          />
        </div>
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 rounded-xl bg-brand-gradient text-xs font-semibold shadow-glow inline-flex items-center gap-2 disabled:opacity-60"
        >
          <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </form>
    </div>
  );
}
