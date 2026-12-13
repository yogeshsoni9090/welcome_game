import { useEffect, useState, useCallback } from 'react';
import {
  Coins,
  ShieldCheck,
  Smartphone,
  Globe,
  History,
  Sparkles,
  Lock,
  QrCode,
  Download,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  X,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { DEFAULT_COIN_PACKAGES } from '@/lib/constants';
import {
  createWebRazorpayOrder,
  verifyWebRazorpayPayment,
  createWebRazorpayQr,
  checkRazorpayQrStatus,
  type RazorpayQrOrderResult,
} from '@/lib/services';
import { formatCoins, formatInrFromPaise, isAndroidPlayApp, timeAgo } from '@/lib/utils';
import type { CoinPackage, PaymentOrder, WalletTransaction } from '@/types/database';

declare global {
  interface Window {
    Razorpay?: any;
  }
}

type QrUiStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'refunded';

export function WalletPage() {
  const { user, profile, wallet, refreshWallet } = useAuth();
  const { pushToast } = useToast();
  const [packages, setPackages] = useState<CoinPackage[]>(DEFAULT_COIN_PACKAGES);
  const [orders, setOrders] = useState<PaymentOrder[]>([]);
  const [ledger, setLedger] = useState<WalletTransaction[]>([]);
  const [busyPkg, setBusyPkg] = useState<string | null>(null);
  const [payMethod, setPayMethod] = useState<'upi_qr' | 'checkout'>('upi_qr');

  // Dynamic UPI QR Payment Modal state
  const [activeQr, setActiveQr] = useState<RazorpayQrOrderResult | null>(null);
  const [qrStatus, setQrStatus] = useState<QrUiStatus>('pending');
  const [qrTxId, setQrTxId] = useState<string | null>(null);
  const [checkingQr, setCheckingQr] = useState(false);

  const androidApp = isAndroidPlayApp();

  const loadWalletData = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    const pkgRes = await supabase.from('coin_packages').select('*').eq('is_active', true).order('sort_order');
    if (pkgRes.data && pkgRes.data.length > 0) setPackages(pkgRes.data as CoinPackage[]);

    if (user) {
      const [ordRes, txRes] = await Promise.all([
        supabase
          .from('payment_orders')
          .select('*, coin_packages(name)')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(30),
        supabase
          .from('wallet_transactions')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(30),
      ]);
      if (ordRes.data) setOrders(ordRes.data as PaymentOrder[]);
      if (txRes.data) setLedger(txRes.data as WalletTransaction[]);
    }
  }, [user]);

  useEffect(() => {
    loadWalletData();
  }, [loadWalletData]);

  const refreshQrStatus = useCallback(
    async (silent = false) => {
      if (!activeQr) return;
      if (!silent) setCheckingQr(true);
      try {
        const res = await checkRazorpayQrStatus(activeQr.orderId);
        setQrStatus(res.status);
        if (res.transactionId) setQrTxId(res.transactionId);
        if (res.status === 'paid') {
          await Promise.all([refreshWallet(), loadWalletData()]);
          pushToast('success', 'Payment Verified!', `${res.coinsCredited ?? activeQr.coins} Paid Coins credited.`);
        } else if (!silent && res.status === 'pending') {
          pushToast('info', 'Still Pending', 'No verified payment received yet. Complete UPI payment and refresh.');
        }
      } catch (err) {
        if (!silent) pushToast('error', 'Status Check Failed', (err as Error).message);
      } finally {
        if (!silent) setCheckingQr(false);
      }
    },
    [activeQr, loadWalletData, pushToast, refreshWallet],
  );

  // Auto-poll payment status every 5s while QR is pending
  useEffect(() => {
    if (!activeQr || qrStatus !== 'pending') return;
    const timer = window.setInterval(() => {
      refreshQrStatus(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activeQr, qrStatus, refreshQrStatus]);

  const handleDownloadQr = async () => {
    if (!activeQr) return;
    try {
      const res = await fetch(activeQr.qrImageUrl);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `welcome_game_upi_${activeQr.orderId.slice(0, 8)}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      window.open(activeQr.qrImageUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handlePurchase = async (pkg: CoinPackage) => {
    if (!user) {
      pushToast('info', 'Sign in required', 'Sign in to purchase coins safely.');
      return;
    }

    if (androidApp) {
      // Strictly Google Play Billing inside Android app — NEVER Razorpay QR or Checkout!
      pushToast(
        'info',
        'Google Play Billing Required',
        `Product ID: ${pkg.google_play_product_id}. Configure Play Console billing to complete verified purchases.`,
      );
      return;
    }

    setBusyPkg(pkg.id);
    try {
      if (payMethod === 'upi_qr') {
        const qrOrder = await createWebRazorpayQr(pkg);
        setActiveQr(qrOrder);
        setQrStatus('pending');
        setQrTxId(null);
        await loadWalletData();
      } else {
        const order = await createWebRazorpayOrder(pkg);
        if (!window.Razorpay) {
          await new Promise<void>((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://checkout.razorpay.com/v1/checkout.js';
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('Could not load Razorpay Checkout SDK.'));
            document.body.appendChild(script);
          });
        }
        const rzp = new window.Razorpay({
          key: order.keyId,
          amount: order.amount,
          currency: order.currency,
          name: 'Welcome_game',
          description: `${order.packageName} (${order.coins} Paid Coins)`,
          order_id: order.orderId,
          prefill: { name: profile?.display_name || '', email: user.email || '' },
          theme: { color: '#7c5cff' },
          handler: async (response: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) => {
            const verified = await verifyWebRazorpayPayment(response);
            pushToast('success', 'Coins Credited!', `${verified.coins_credited ?? order.coins} Paid Coins added.`);
            await Promise.all([refreshWallet(), loadWalletData()]);
          },
        });
        rzp.open();
      }
    } catch (err) {
      pushToast('error', 'Payment Setup Required', (err as Error).message);
    } finally {
      setBusyPkg(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Coins className="w-6 h-6 text-brand-gold" /> Coin Wallet &amp; Store
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Server-verified balances with dynamic Razorpay UPI QR codes (Web) and an immutable ledger. Coins are non-transferable and non-redeemable.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 self-start">
          {androidApp ? <Smartphone className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
          {androidApp ? 'Google Play Billing' : 'Razorpay UPI QR & Checkout'}
        </span>
      </div>

      {/* Balance Cards */}
      <div className="grid sm:grid-cols-3 gap-4">
        <div className="rounded-3xl p-5 glass-card border border-brand-gold/30 shadow-glow-gold">
          <p className="text-xs uppercase tracking-wider text-slate-400">Total Balance</p>
          <p className="font-display text-3xl font-bold text-gold mt-1">
            {formatCoins((wallet?.free_coins ?? 0) + (wallet?.paid_coins ?? 0))}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Free + Paid coins combined</p>
        </div>
        <div className="rounded-3xl p-5 glass-card border border-emerald-500/20">
          <p className="text-xs uppercase tracking-wider text-slate-400">Free Coins</p>
          <p className="font-display text-2xl font-bold text-emerald-300 mt-1">{formatCoins(wallet?.free_coins ?? 0)}</p>
          <p className="text-[11px] text-slate-400 mt-1">From daily rewards &amp; events</p>
        </div>
        <div className="rounded-3xl p-5 glass-card border border-brand-violet/25">
          <p className="text-xs uppercase tracking-wider text-slate-400">Paid Coins</p>
          <p className="font-display text-2xl font-bold text-violet-300 mt-1">{formatCoins(wallet?.paid_coins ?? 0)}</p>
          <p className="text-[11px] text-slate-400 mt-1">Verified store purchases</p>
        </div>
      </div>

      {/* Web Payment Method Toggle */}
      {!androidApp && (
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setPayMethod('upi_qr')}
            className={`px-4 py-2 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-all ${
              payMethod === 'upi_qr'
                ? 'bg-brand-violet text-white border-brand-violet shadow-glow'
                : 'bg-obsidian-900 text-slate-300 border-white/10'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" /> UPI QR Code (GPay / PhonePe / Paytm)
          </button>
          <button
            onClick={() => setPayMethod('checkout')}
            className={`px-4 py-2 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-all ${
              payMethod === 'checkout'
                ? 'bg-brand-violet text-white border-brand-violet shadow-glow'
                : 'bg-obsidian-900 text-slate-300 border-white/10'
            }`}
          >
            <Globe className="w-3.5 h-3.5" /> Cards / Net Banking / UPI Checkout
          </button>
        </div>
      )}

      {/* Coin Packages */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-bold">Top-Up Paid Coins</h2>
          <span className="text-xs text-slate-400 inline-flex items-center gap-1">
            <Lock className="w-3.5 h-3.5 text-emerald-400" /> Webhook-verified credits only
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {packages.map((pkg) => (
            <div
              key={pkg.id}
              className={`relative rounded-3xl p-4 glass-card border flex flex-col justify-between gap-4 transition-all ${
                pkg.is_popular ? 'border-brand-gold/60 shadow-glow-gold' : 'border-white/10 hover:border-brand-violet/40'
              }`}
            >
              {pkg.is_popular && (
                <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-gold-gradient text-obsidian-950 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap inline-flex items-center gap-1">
                  <Sparkles className="w-2.5 h-2.5" /> Popular
                </span>
              )}
              <div className="text-center pt-1">
                <Coins className="w-7 h-7 text-brand-gold mx-auto mb-2" />
                <p className="font-display text-xl font-bold text-white">{pkg.coins.toLocaleString('en-IN')}</p>
                <p className="text-[11px] text-slate-400">{pkg.name}</p>
              </div>
              <button
                onClick={() => handlePurchase(pkg)}
                disabled={busyPkg === pkg.id}
                className="w-full py-2.5 rounded-xl bg-brand-gradient text-xs font-bold text-white shadow-glow hover:opacity-95 disabled:opacity-60"
              >
                {busyPkg === pkg.id ? 'Creating QR…' : `Buy · ${formatInrFromPaise(pkg.price_inr_paise)}`}
              </button>
            </div>
          ))}
        </div>

        <div className="rounded-2xl p-4 bg-obsidian-900/70 border border-white/5 flex items-start gap-2.5 text-xs text-slate-300">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <p>
            <strong>Security Guarantee:</strong> Every website QR code is a dynamic, single-use Razorpay UPI QR tied to an exact amount and internal order ID. Screenshots are never accepted as proof. Coins credit automatically only after verified Razorpay webhook or server-side API confirmation. Android Play builds strictly use Google Play Billing.
          </p>
        </div>
      </section>

      {/* Purchase History Table */}
      <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-3 overflow-x-auto">
        <h2 className="font-display text-base font-bold flex items-center gap-2">
          <History className="w-4 h-4 text-brand-cyan" /> Purchase Transaction History
        </h2>
        {orders.length === 0 ? (
          <p className="text-xs text-slate-400 py-6 text-center">No coin purchases recorded yet.</p>
        ) : (
          <table className="w-full text-left text-xs min-w-[680px]">
            <thead className="text-slate-400 border-b border-white/10 uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-2.5 pr-3">Date</th>
                <th className="py-2.5 pr-3">Package</th>
                <th className="py-2.5 pr-3">Amount</th>
                <th className="py-2.5 pr-3">Method</th>
                <th className="py-2.5 pr-3">Status</th>
                <th className="py-2.5 pr-3">Coins</th>
                <th className="py-2.5 pr-3">Refund</th>
                <th className="py-2.5">Transaction ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {orders.map((o) => (
                <tr key={o.id} className="hover:bg-white/[0.02]">
                  <td className="py-3 pr-3 text-slate-300">{new Date(o.created_at).toLocaleString('en-IN')}</td>
                  <td className="py-3 pr-3 font-medium text-white">{o.coin_packages?.name || 'Coin Pack'}</td>
                  <td className="py-3 pr-3 font-semibold text-amber-200">{formatInrFromPaise(o.amount_paise)}</td>
                  <td className="py-3 pr-3 uppercase text-slate-400">{(o.payment_method || o.provider).replace('_', ' ')}</td>
                  <td className="py-3 pr-3">
                    <span
                      className={`px-2 py-0.5 rounded-full font-semibold uppercase text-[10px] ${
                        o.status === 'paid'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : o.status === 'created'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-rose-500/20 text-rose-300'
                      }`}
                    >
                      {o.status === 'created' ? 'pending' : o.status}
                    </span>
                  </td>
                  <td className="py-3 pr-3 text-emerald-300 font-semibold">{o.coins_to_credit}</td>
                  <td className="py-3 pr-3 text-slate-400 capitalize">{o.refund_status || 'none'}</td>
                  <td className="py-3 font-mono text-[11px] text-slate-400">
                    {o.provider_payment_id || o.provider_order_id}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* Immutable Ledger */}
      <section className="glass-card rounded-3xl p-5 border border-white/10 space-y-3">
        <h2 className="font-display text-base font-bold">Wallet Coin Ledger (Immutable)</h2>
        {ledger.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">No ledger entries yet.</p>
        ) : (
          <div className="divide-y divide-white/5">
            {ledger.map((tx) => (
              <div key={tx.id} className="py-3 flex items-center justify-between gap-4 text-xs">
                <div>
                  <p className="font-semibold text-white">{tx.description || tx.tx_type.replace('_', ' ')}</p>
                  <p className="text-slate-400">
                    {tx.coin_type.toUpperCase()} coin · {timeAgo(tx.created_at)}
                  </p>
                </div>
                <span className={`font-bold ${tx.amount >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {tx.amount >= 0 ? '+' : ''}
                  {tx.amount}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Dynamic UPI QR Code Modal */}
      {activeQr && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md glass-card rounded-3xl p-6 border border-brand-violet/40 shadow-glow space-y-5 relative">
            <button
              onClick={() => setActiveQr(null)}
              className="absolute top-4 right-4 p-2 rounded-xl bg-obsidian-900 text-slate-400 hover:text-white"
              aria-label="Close payment modal"
            >
              <X className="w-4 h-4" />
            </button>

            {qrStatus === 'paid' ? (
              <div className="text-center space-y-3 py-4">
                <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto" />
                <h3 className="font-display text-2xl font-bold text-emerald-300">Payment Successful!</h3>
                <p className="text-sm text-slate-300">
                  <strong>{activeQr.coins} Paid Coins</strong> have been credited to your wallet.
                </p>
                <p className="text-xs font-mono text-slate-400 bg-obsidian-900 rounded-xl p-2.5">
                  Transaction ID: {qrTxId || activeQr.orderId}
                </p>
                <button
                  onClick={() => setActiveQr(null)}
                  className="w-full py-3 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow mt-2"
                >
                  Done
                </button>
              </div>
            ) : (
              <>
                <div className="text-center space-y-1">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-brand-violet/20 text-violet-200 border border-brand-violet/30">
                    {qrStatus === 'pending' && <Clock className="w-3 h-3 text-amber-300" />}
                    {(qrStatus === 'failed' || qrStatus === 'expired') && <XCircle className="w-3 h-3 text-rose-400" />}
                    Status: {qrStatus.toUpperCase()}
                  </span>
                  <h3 className="font-display text-xl font-bold pt-1">Scan UPI QR to Pay</h3>
                  <p className="text-xs text-slate-400">
                    {activeQr.packageName} · <strong className="text-amber-200">{formatInrFromPaise(activeQr.amountPaise)}</strong> for{' '}
                    <strong className="text-white">{activeQr.coins} Paid Coins</strong>
                  </p>
                </div>

                <div className="bg-white p-4 rounded-2xl mx-auto w-56 h-56 flex items-center justify-center shadow-lg">
                  <img
                    src={activeQr.qrImageUrl}
                    alt="Razorpay Dynamic UPI QR Code"
                    className="w-full h-full object-contain"
                  />
                </div>

                <p className="text-[11px] text-center text-slate-400 leading-relaxed">
                  Scan with Google Pay, PhonePe, Paytm, or any UPI app. Expires at{' '}
                  {new Date(activeQr.expiresAt).toLocaleTimeString('en-IN')}. Single-use dynamic QR verified via Razorpay webhook.
                </p>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={handleDownloadQr}
                    className="py-2.5 rounded-xl bg-obsidian-900 border border-white/15 text-xs font-semibold text-white hover:border-brand-cyan inline-flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" /> Download QR
                  </button>
                  <button
                    onClick={() => refreshQrStatus(false)}
                    disabled={checkingQr}
                    className="py-2.5 rounded-xl bg-brand-gradient text-xs font-semibold text-white shadow-glow inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    <RefreshCw className={`w-4 h-4 ${checkingQr ? 'animate-spin' : ''}`} />
                    Refresh Status
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
