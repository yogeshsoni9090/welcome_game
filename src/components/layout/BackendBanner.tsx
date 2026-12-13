import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { isSupabaseConfigured } from '@/lib/supabase';

export function BackendBanner() {
  if (isSupabaseConfigured) return null;

  return (
    <div className="mx-4 mt-3 lg:mx-6 rounded-2xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <p className="text-xs text-amber-100/90 leading-relaxed">
          <span className="font-semibold text-amber-300">Setup Mode:</span> Live backend credentials are not connected yet.
          Add your Supabase, LiveKit, and payment keys in <code className="px-1 py-0.5 rounded bg-black/30 text-amber-200">.env.local</code>{' '}
          to enable live accounts, voice rooms, and verified transactions. No fake users or simulated payments are active.
        </p>
      </div>
      <Link
        to="/admin"
        className="text-xs font-semibold text-amber-300 hover:text-amber-200 whitespace-nowrap underline underline-offset-2"
      >
        View Setup Guide
      </Link>
    </div>
  );
}

export function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
        ok
          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
          : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
      }`}
    >
      {ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
      {label}
    </span>
  );
}
