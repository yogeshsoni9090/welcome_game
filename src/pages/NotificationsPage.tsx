import { useEffect, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { timeAgo } from '@/lib/utils';
import type { AppNotification } from '@/types/database';

export function NotificationsPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<AppNotification[]>([]);

  const load = async () => {
    if (!user || !isSupabaseConfigured) return;
    const { data } = await supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30);
    if (data) setItems(data as AppNotification[]);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const markAllRead = async () => {
    if (!user || !isSupabaseConfigured) return;
    await supabase.from('notifications').update({ is_read: true }).eq('user_id', user.id).eq('is_read', false);
    load();
  };

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <Bell className="w-6 h-6 text-brand-cyan" /> Notifications
        </h1>
        {items.some((i) => !i.is_read) && (
          <button
            onClick={markAllRead}
            className="text-xs font-semibold text-brand-cyan hover:underline inline-flex items-center gap-1"
          >
            <CheckCheck className="w-4 h-4" /> Mark all read
          </button>
        )}
      </div>

      <div className="glass-card rounded-3xl p-4 border border-white/10">
        {items.length === 0 ? (
          <p className="text-xs text-slate-400 py-10 text-center">You're all caught up! No notifications yet.</p>
        ) : (
          <div className="divide-y divide-white/5">
            {items.map((n) => (
              <div key={n.id} className={`py-3.5 px-2 flex items-start justify-between gap-3 ${!n.is_read ? 'bg-brand-violet/5 rounded-xl' : ''}`}>
                <div>
                  <p className="text-sm font-semibold text-white">{n.title}</p>
                  <p className="text-xs text-slate-300 mt-0.5">{n.body}</p>
                </div>
                <span className="text-[11px] text-slate-500 whitespace-nowrap">{timeAgo(n.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
