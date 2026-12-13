import { useEffect, useState } from 'react';
import { MessageSquare, Send, ShieldBan, Flag, UserPlus } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { DirectMessage, Profile } from '@/types/database';

export function MessagesPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [contacts, setContacts] = useState<Profile[]>([]);
  const [selected, setSelected] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (!user || !isSupabaseConfigured) return;
    supabase
      .from('profiles')
      .select('id, username, display_name, avatar_url, vip_level, status, last_seen_at')
      .neq('id', user.id)
      .limit(20)
      .then(({ data }) => {
        if (data) setContacts(data as Profile[]);
      });
  }, [user]);

  useEffect(() => {
    if (!user || !selected || !isSupabaseConfigured) return;
    const loadThread = async () => {
      const { data } = await supabase
        .from('messages')
        .select('*')
        .or(`and(sender_id.eq.${user.id},receiver_id.eq.${selected.id}),and(sender_id.eq.${selected.id},receiver_id.eq.${user.id})`)
        .order('created_at', { ascending: true });
      if (data) setMessages(data as DirectMessage[]);
    };
    loadThread();
  }, [user, selected]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || !user || !selected || !isSupabaseConfigured) return;
    const content = draft.trim();
    setDraft('');
    const { data, error } = await supabase
      .from('messages')
      .insert({ sender_id: user.id, receiver_id: selected.id, content })
      .select('*')
      .single();
    if (error) {
      pushToast('error', 'Message failed', error.message);
    } else if (data) {
      setMessages((prev) => [...prev, data as DirectMessage]);
    }
  };

  const handleAddFriend = async (friendId: string) => {
    if (!user || !isSupabaseConfigured) return;
    const { error } = await supabase.from('friendships').insert({ user_id: user.id, friend_id: friendId, status: 'pending' });
    if (error) pushToast('error', 'Friend request', error.message);
    else pushToast('success', 'Request sent', 'Friend request delivered.');
  };

  const handleBlock = async (blockedId: string) => {
    if (!user || !isSupabaseConfigured) return;
    const { error } = await supabase.from('user_blocks').insert({ blocker_id: user.id, blocked_id: blockedId });
    if (error) pushToast('error', 'Block user', error.message);
    else pushToast('info', 'User blocked', 'They can no longer message you.');
  };

  const handleReport = async (reportedId: string) => {
    if (!user || !isSupabaseConfigured) return;
    const { error } = await supabase.from('reports').insert({
      reporter_id: user.id,
      reported_user_id: reportedId,
      reason: 'Inappropriate chat behavior',
    });
    if (error) pushToast('error', 'Report failed', error.message);
    else pushToast('success', 'Report submitted', 'Our moderation team will review it.');
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-bold flex items-center gap-2">
          <MessageSquare className="w-6 h-6 text-brand-cyan" /> Messages &amp; Friends
        </h1>
        <p className="text-sm text-slate-400 mt-1">Private end-to-end RLS-protected messaging, friend requests, block &amp; report.</p>
      </div>

      <div className="grid md:grid-cols-3 gap-4 min-h-[480px]">
        <div className="glass-card rounded-3xl p-4 border border-white/10 space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-2 pb-1">Players</h2>
          {contacts.length === 0 ? (
            <p className="text-xs text-slate-500 p-3">
              {user ? 'No other players found yet.' : 'Sign in with Supabase connected to message friends.'}
            </p>
          ) : (
            contacts.map((c) => (
              <button
                key={c.id}
                onClick={() => setSelected(c)}
                className={`w-full flex items-center gap-3 p-2.5 rounded-2xl text-left transition-colors ${
                  selected?.id === c.id ? 'bg-brand-violet/20 border border-brand-violet/40' : 'hover:bg-white/5 border border-transparent'
                }`}
              >
                <Avatar src={c.avatar_url} name={c.display_name} size="sm" vipLevel={c.vip_level} status={c.status} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">{c.display_name}</p>
                  <p className="text-[11px] text-slate-400 truncate">@{c.username}</p>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="md:col-span-2 glass-card rounded-3xl p-4 border border-white/10 flex flex-col">
          {!selected ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-slate-400">
              <MessageSquare className="w-10 h-10 mb-2 opacity-40" />
              <p className="text-sm font-medium">Select a player to start chatting</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between pb-3 border-b border-white/5">
                <div className="flex items-center gap-2.5">
                  <Avatar src={selected.avatar_url} name={selected.display_name} size="sm" vipLevel={selected.vip_level} status={selected.status} />
                  <div>
                    <p className="text-sm font-semibold">{selected.display_name}</p>
                    <p className="text-[11px] text-slate-400">@{selected.username}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button onClick={() => handleAddFriend(selected.id)} className="p-2 rounded-xl bg-obsidian-900 text-emerald-300 hover:bg-emerald-500/20" title="Add friend">
                    <UserPlus className="w-4 h-4" />
                  </button>
                  <button onClick={() => handleBlock(selected.id)} className="p-2 rounded-xl bg-obsidian-900 text-amber-300 hover:bg-amber-500/20" title="Block user">
                    <ShieldBan className="w-4 h-4" />
                  </button>
                  <button onClick={() => handleReport(selected.id)} className="p-2 rounded-xl bg-obsidian-900 text-rose-300 hover:bg-rose-500/20" title="Report user">
                    <Flag className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto py-4 space-y-2">
                {messages.map((m) => (
                  <div key={m.id} className={`flex ${m.sender_id === user?.id ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[75%] px-3.5 py-2 rounded-2xl text-xs ${
                        m.sender_id === user?.id
                          ? 'bg-brand-violet text-white rounded-br-sm'
                          : 'bg-obsidian-800 text-slate-200 rounded-bl-sm'
                      }`}
                    >
                      {m.content}
                    </div>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSend} className="pt-3 border-t border-white/5 flex gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Type a private message…"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-sm focus:outline-none focus:border-brand-cyan"
                />
                <button type="submit" className="px-4 rounded-xl bg-brand-gradient text-white">
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
