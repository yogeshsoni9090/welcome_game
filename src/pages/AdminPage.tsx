import { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldAlert,
  Users,
  Radio,
  Flag,
  CreditCard,
  Lock,
  Ban,
  Search,
  Clock,
  VolumeX,
  CheckCircle2,
  XCircle,
  ClipboardList,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { StatusPill } from '@/components/layout/BackendBanner';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatInrFromPaise, timeAgo } from '@/lib/utils';
import type { AdminAuditLog, AdminDashboardCounts, PaymentOrder, Profile, ReportItem, Room } from '@/types/database';

type AdminTab = 'overview' | 'users' | 'rooms' | 'reports' | 'payments' | 'audit';

export function AdminPage() {
  const { user, isAdmin, adminRole, adminError, loading: authLoading } = useAuth();
  const { pushToast } = useToast();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<Profile[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [payments, setPayments] = useState<PaymentOrder[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);
  const [counts, setCounts] = useState<AdminDashboardCounts | null>(null);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const livekitUrl = import.meta.env.VITE_LIVEKIT_URL as string | undefined;
  const razorpayKey = import.meta.env.VITE_RAZORPAY_KEY_ID as string | undefined;

  const loadAdminData = useCallback(async () => {
    if (!isSupabaseConfigured || !isAdmin) return;
    setLoading(true);
    setLoadErrors([]);
    const errors: string[] = [];

    const [uRes, cRes, rRes, repRes, payRes, logRes] = await Promise.all([
      supabase.rpc('admin_list_users', { p_search: null, p_limit: 100 }),
      supabase.rpc('admin_dashboard_counts'),
      supabase
        .from('rooms')
        .select('id, host_id, title, description, announcement, category, visibility, max_participants, status, livekit_room_name, theme, is_trending, participant_count, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase.from('reports').select('*').order('created_at', { ascending: false }).limit(100),
      supabase.from('payment_orders').select('*, coin_packages(name)').order('created_at', { ascending: false }).limit(100),
      supabase.from('admin_audit_logs').select('*').order('created_at', { ascending: false }).limit(100),
    ]);

    if (uRes.error) errors.push(`Users: ${uRes.error.message}`);
    else if (uRes.data) setUsers(uRes.data as Profile[]);

    if (cRes.error) errors.push(`Dashboard counts: ${cRes.error.message}`);
    else if (cRes.data) setCounts(cRes.data as AdminDashboardCounts);

    if (rRes.error) errors.push(`Rooms: ${rRes.error.message}`);
    else if (rRes.data) setRooms(rRes.data as Room[]);

    if (repRes.error) errors.push(`Reports: ${repRes.error.message}`);
    else if (repRes.data) setReports(repRes.data as ReportItem[]);

    if (payRes.error) errors.push(`Payments: ${payRes.error.message}`);
    else if (payRes.data) setPayments(payRes.data as PaymentOrder[]);

    if (logRes.error) errors.push(`Audit logs: ${logRes.error.message}`);
    else if (logRes.data) setAuditLogs(logRes.data as AdminAuditLog[]);

    setLoadErrors(errors);
    setLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  const runAdminAction = async (action: string, payload: Record<string, unknown>, label?: string) => {
    const { error } = await supabase.functions.invoke('admin-actions', { body: { action, payload } });
    if (error) {
      pushToast('error', 'Admin Action Failed', error.message);
    } else {
      pushToast('success', 'Action Logged', label || `${action} executed by server.`);
      await loadAdminData();
    }
  };

  const filteredUsers = search.trim()
    ? users.filter((u) => {
        const q = search.toLowerCase();
        return (
          u.username.toLowerCase().includes(q) ||
          u.display_name.toLowerCase().includes(q) ||
          u.id.toLowerCase().includes(q) ||
          (u.phone || '').includes(q)
        );
      })
    : users;

  const onlineCount = counts?.online_users ?? users.filter((u) => u.status === 'online' || u.status === 'in_room').length;
  const activeRoomsCount = counts?.active_rooms ?? rooms.filter((r) => r.status === 'live').length;
  const successfulPaymentsCount = counts?.successful_payments ?? payments.filter((p) => p.status === 'paid').length;
  const pendingPaymentsCount = counts?.pending_payments ?? payments.filter((p) => p.status === 'created').length;
  const bannedCount = counts?.banned_users ?? users.filter((u) => u.is_banned).length;
  const totalRevenuePaise = counts?.revenue_paise ?? payments.filter((p) => p.status === 'paid').reduce((s, p) => s + (p.amount_paise || 0), 0);
  const totalUsersCount = counts?.total_users ?? users.length;
  const totalPaymentsCount = counts?.total_payments ?? payments.length;
  const totalReportsCount = counts?.total_reports ?? reports.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <ShieldAlert className="w-6 h-6 text-rose-400" /> Admin &amp; Moderation Center
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Protected by PostgreSQL RLS, <code>admin_roles</code>, server-side Edge Functions, and immutable audit logs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <>
              <button
                onClick={loadAdminData}
                className="px-3 py-1.5 rounded-xl bg-obsidian-900 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </button>
              <span className="px-3 py-1 rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/40 text-xs font-bold uppercase">
                {adminRole}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Service Integration Checklist */}
      <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-3">
        <h2 className="font-display font-bold text-sm uppercase tracking-wider text-slate-300">
          Integration Health Checklist
        </h2>
        <div className="flex flex-wrap gap-2">
          <StatusPill ok={isSupabaseConfigured} label={isSupabaseConfigured ? 'Supabase Connected' : 'Supabase Pending'} />
          <StatusPill
            ok={Boolean(livekitUrl && !livekitUrl.includes('YOUR_PROJECT'))}
            label={livekitUrl && !livekitUrl.includes('YOUR_PROJECT') ? 'LiveKit URL Set' : 'LiveKit Pending'}
          />
          <StatusPill
            ok={Boolean(razorpayKey && !razorpayKey.includes('XXXX'))}
            label={razorpayKey && !razorpayKey.includes('XXXX') ? 'Razorpay Web Key Set' : 'Razorpay Pending'}
          />
          <StatusPill ok={false} label="SMS OTP Provider (Supabase Auth)" />
          <StatusPill ok={false} label="Google Play Service Account (Server)" />
        </div>
      </section>

      {authLoading ? (
        <div className="glass-card rounded-3xl p-10 border border-white/10 text-center space-y-2">
          <RefreshCw className="w-8 h-8 text-brand-cyan mx-auto animate-spin" />
          <p className="text-sm text-slate-300">Verifying administrator permissions…</p>
        </div>
      ) : !isAdmin ? (
        <div className="glass-card rounded-3xl p-10 border border-rose-500/25 text-center space-y-3">
          <Lock className="w-10 h-10 text-rose-400 mx-auto" />
          <h2 className="font-display text-lg font-bold">Owner / Administrator Access Required</h2>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {!user
              ? 'Please sign in first. Only verified rows in public.admin_roles can access this dashboard.'
              : 'Regular users and room hosts cannot access platform-wide moderation, user bans, reports, or payment monitoring. Add your user UUID to public.admin_roles in Supabase SQL Editor to grant owner access.'}
          </p>
          {adminError && (
            <p className="text-xs text-rose-200 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 max-w-lg mx-auto leading-relaxed">
              <strong>Role Check Error:</strong> {adminError}
              {adminError.toLowerCase().includes('recursion') && (
                <> — Run <code>supabase/migrations/0005_fix_admin_roles_rls.sql</code> in Supabase SQL Editor to fix the recursive RLS policy.</>
              )}
            </p>
          )}
        </div>
      ) : (
        <>
          {/* Admin Tabs */}
          <div className="flex gap-2 overflow-x-auto pb-1">
            {([
              ['overview', 'Overview', ShieldAlert],
              ['users', 'Users', Users],
              ['rooms', 'Voice Rooms', Radio],
              ['reports', 'Reports', Flag],
              ['payments', 'Payments', CreditCard],
              ['audit', 'Audit Logs', ClipboardList],
            ] as [AdminTab, string, any][]).map(([key, label, Icon]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`px-4 py-2 rounded-full text-xs font-semibold border whitespace-nowrap inline-flex items-center gap-1.5 transition-all ${
                  tab === key
                    ? 'bg-rose-500/25 border-rose-500/50 text-rose-100'
                    : 'bg-obsidian-900 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>

          {loadErrors.length > 0 && (
            <div className="rounded-2xl p-4 bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 space-y-1.5">
              <p className="font-bold">Database Query Error(s) Detected:</p>
              <ul className="list-disc pl-5 space-y-0.5">
                {loadErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
              <p className="text-rose-300/90 pt-1">
                Run <code>supabase/migrations/0006_fix_database_permissions_and_security.sql</code> in Supabase SQL Editor to grant least-privilege permissions and create the secure admin RPCs.
              </p>
            </div>
          )}

          {tab === 'overview' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                { label: 'Total Registered Users', value: totalUsersCount },
                { label: 'Online Users', value: onlineCount },
                { label: 'Active Voice Rooms', value: activeRoomsCount },
                { label: 'Total Coin Purchases', value: totalPaymentsCount },
                { label: 'Successful Payments', value: `${successfulPaymentsCount} (${formatInrFromPaise(totalRevenuePaise)})` },
                { label: 'Pending Payments', value: pendingPaymentsCount },
                { label: 'Total Reports', value: totalReportsCount },
                { label: 'Banned Users', value: bannedCount },
              ].map((stat) => (
                <div key={stat.label} className="glass-card rounded-2xl p-4 border border-white/10">
                  <p className="text-[11px] text-slate-400">{stat.label}</p>
                  <p className="font-display text-xl font-bold mt-1 text-white">{stat.value}</p>
                </div>
              ))}
            </div>
          )}

          {tab === 'users' && (
            <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-4">
              <div className="relative max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by username, user ID, or phone…"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-obsidian-900 border border-white/10 text-xs focus:outline-none focus:border-brand-cyan"
                />
              </div>

              <div className="divide-y divide-white/5">
                {filteredUsers.map((u) => (
                  <div key={u.id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-white">
                        {u.display_name} <span className="text-slate-400">@{u.username}</span>{' '}
                        {u.is_banned && <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">BANNED</span>}
                      </p>
                      <p className="text-[11px] text-slate-400 font-mono">ID: {u.id} {u.phone ? `· ${u.phone}` : ''}</p>
                      {u.admin_notes && <p className="text-[11px] text-amber-300/80">Note: {u.admin_notes}</p>}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <button
                        onClick={() => {
                          const hours = window.prompt('Suspend user for how many hours?', '24');
                          if (hours) runAdminAction('suspend_user', { targetUserId: u.id, hours: Number(hours), reason: `Suspended ${hours}h` });
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 text-amber-200 border border-amber-500/30 inline-flex items-center gap-1"
                      >
                        <Clock className="w-3.5 h-3.5" /> Suspend
                      </button>
                      <button
                        onClick={() => runAdminAction('global_mute_user', { targetUserId: u.id, hours: 12, reason: 'Muted across rooms' })}
                        className="px-2.5 py-1.5 rounded-lg bg-violet-500/15 text-violet-200 border border-violet-500/30 inline-flex items-center gap-1"
                      >
                        <VolumeX className="w-3.5 h-3.5" /> Mute 12h
                      </button>
                      <button
                        onClick={() => {
                          const note = window.prompt('Private admin note for this user:', u.admin_notes || '');
                          if (note !== null) runAdminAction('add_admin_note', { targetUserId: u.id, note });
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-obsidian-900 text-slate-300 border border-white/10"
                      >
                        Note
                      </button>
                      <button
                        onClick={() =>
                          runAdminAction(
                            u.is_banned ? 'unban_user' : 'ban_user',
                            { targetUserId: u.id, reason: 'Admin moderation action' },
                            u.is_banned ? 'User unbanned.' : 'User permanently banned.',
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-200 border border-rose-500/30 inline-flex items-center gap-1"
                      >
                        <Ban className="w-3.5 h-3.5" /> {u.is_banned ? 'Unban' : 'Ban'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {tab === 'rooms' && (
            <section className="glass-card rounded-3xl p-5 border border-white/10 divide-y divide-white/5">
              {rooms.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">No rooms found.</p>
              ) : (
                rooms.map((r) => (
                  <div key={r.id} className="py-3.5 flex items-center justify-between gap-4 text-xs">
                    <div>
                      <p className="font-semibold text-white">
                        {r.title} <span className="text-slate-400 uppercase text-[10px]">({r.status})</span>
                      </p>
                      <p className="text-slate-400">{r.participant_count}/{r.max_participants} seats · {r.category}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {r.status === 'live' && (
                        <>
                          <Link
                            to={`/room/${r.id}`}
                            className="px-3 py-1.5 rounded-lg bg-brand-violet/20 text-violet-200 border border-brand-violet/30 inline-flex items-center gap-1"
                          >
                            <ExternalLink className="w-3.5 h-3.5" /> Monitor
                          </Link>
                          <button
                            onClick={() => runAdminAction('close_room', { roomId: r.id, reason: 'Closed by admin' })}
                            className="px-3 py-1.5 rounded-lg bg-rose-500/20 text-rose-200 border border-rose-500/30"
                          >
                            Close Room
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {tab === 'reports' && (
            <section className="glass-card rounded-3xl p-5 border border-white/10 divide-y divide-white/5">
              {reports.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">No user reports submitted yet.</p>
              ) : (
                reports.map((rep) => (
                  <div key={rep.id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200 uppercase text-[10px] font-bold">
                          {(rep.category || 'other').replace('_', ' ')}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-obsidian-800 text-slate-300 uppercase text-[10px]">
                          {rep.status}
                        </span>
                        <span className="text-slate-500">{timeAgo(rep.created_at)}</span>
                      </div>
                      <p className="font-semibold text-white">{rep.reason}</p>
                      {rep.details && <p className="text-slate-400">{rep.details}</p>}
                    </div>
                    <div className="flex gap-1.5 flex-wrap">
                      <button
                        onClick={() =>
                          runAdminAction('resolve_report', {
                            reportId: rep.id,
                            targetUserId: rep.reported_user_id,
                            status: 'reviewing',
                            note: 'Marked under review',
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 text-amber-200 border border-amber-500/30"
                      >
                        Under Review
                      </button>
                      <button
                        onClick={() =>
                          runAdminAction('resolve_report', {
                            reportId: rep.id,
                            targetUserId: rep.reported_user_id,
                            status: 'resolved',
                            note: 'Resolved by admin',
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-200 border border-emerald-500/30 inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Resolve
                      </button>
                      <button
                        onClick={() =>
                          runAdminAction('resolve_report', {
                            reportId: rep.id,
                            targetUserId: rep.reported_user_id,
                            status: 'dismissed',
                            note: 'Rejected by admin',
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-obsidian-900 text-slate-300 border border-white/10 inline-flex items-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" /> Reject
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          {tab === 'payments' && (
            <section className="glass-card rounded-3xl p-5 border border-white/10 overflow-x-auto">
              <table className="w-full text-left text-xs min-w-[640px]">
                <thead className="text-slate-400 border-b border-white/10 uppercase text-[10px]">
                  <tr>
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Package</th>
                    <th className="py-2 pr-3">Amount</th>
                    <th className="py-2 pr-3">Method</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Order / Payment ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 pr-3 text-slate-300">{new Date(p.created_at).toLocaleString('en-IN')}</td>
                      <td className="py-2.5 pr-3 text-white">{p.coin_packages?.name || 'Coin Pack'}</td>
                      <td className="py-2.5 pr-3 text-amber-200 font-semibold">{formatInrFromPaise(p.amount_paise)}</td>
                      <td className="py-2.5 pr-3 uppercase text-slate-400">{(p.payment_method || p.provider).replace('_', ' ')}</td>
                      <td className="py-2.5 pr-3 uppercase font-bold text-[10px]">{p.status === 'created' ? 'pending' : p.status}</td>
                      <td className="py-2.5 font-mono text-[11px] text-slate-400">{p.provider_payment_id || p.provider_order_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {tab === 'audit' && (
            <section className="glass-card rounded-3xl p-5 border border-white/10 divide-y divide-white/5">
              {auditLogs.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">No administrative actions logged yet.</p>
              ) : (
                auditLogs.map((log) => (
                  <div key={log.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                    <div>
                      <p className="font-semibold text-white uppercase">{log.action.replace(/_/g, ' ')}</p>
                      <p className="text-slate-400">{log.reason || 'Logged by server'}</p>
                    </div>
                    <span className="text-slate-500 whitespace-nowrap">{timeAgo(log.created_at)}</span>
                  </div>
                ))
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
