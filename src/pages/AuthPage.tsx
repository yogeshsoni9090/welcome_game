import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Mail, Lock, User, Phone, KeyRound, ArrowRight, ShieldCheck, RotateCcw, Edit3 } from 'lucide-react';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import { loginSchema, registerSchema } from '@/lib/validation';
import { isValidPhoneE164, normalizeIndianPhone } from '@/lib/utils';

type Mode = 'login' | 'register' | 'phone' | 'reset';

export function AuthPage() {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('+91');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);

  const { signInWithEmail, signUpWithEmail, signInWithPhoneOtp, verifyPhoneOtp, resetPassword, isConfigured } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  // 60-second resend OTP countdown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  const sendOtp = async () => {
    if (resendCooldown > 0 || submitting) return;
    const formatted = normalizeIndianPhone(phone);
    if (!isValidPhoneE164(formatted)) {
      const msg = 'Enter a valid 10-digit Indian mobile number or E.164 format (e.g. +919876543210).';
      setOtpError(msg);
      throw new Error(msg);
    }
    setOtpError(null);
    setPhone(formatted);
    await signInWithPhoneOtp(formatted);
    setOtpSent(true);
    setResendCooldown(60);
    pushToast('info', 'OTP Sent', `Verification code requested for ${formatted}.`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setOtpError(null);
    try {
      if (mode === 'login') {
        const parsed = loginSchema.safeParse({ email, password });
        if (!parsed.success) throw new Error(parsed.error.issues[0].message);
        await signInWithEmail(email, password);
        pushToast('success', 'Welcome back!', 'Signed in to Welcome_game.');
        navigate('/');
      } else if (mode === 'register') {
        const parsed = registerSchema.safeParse({ username, displayName, email, password });
        if (!parsed.success) throw new Error(parsed.error.issues[0].message);
        await signUpWithEmail({ email, password, username, displayName });
        pushToast('success', 'Account created', 'Check your email to confirm your account, then sign in.');
        setMode('login');
      } else if (mode === 'phone') {
        if (!otpSent) {
          await sendOtp();
        } else {
          if (!/^\d{6}$/.test(otp.trim())) {
            throw new Error('Enter the exact 6-digit numeric OTP code.');
          }
          const formatted = normalizeIndianPhone(phone);
          await verifyPhoneOtp(formatted, otp.trim());
          pushToast('success', 'Phone verified', 'Signed in to Welcome_game.');
          navigate('/');
        }
      } else if (mode === 'reset') {
        if (!email.includes('@')) throw new Error('Enter a valid email address');
        await resetPassword(email);
        pushToast('success', 'Reset link sent', 'Check your inbox for password recovery instructions.');
        setMode('login');
      }
    } catch (err) {
      const raw = (err as Error).message || 'Authentication failed';
      if (mode === 'phone') {
        const hint = raw.toLowerCase().includes('provider') || raw.toLowerCase().includes('sms') || raw.toLowerCase().includes('unsupported')
          ? `${raw} — Enable Phone Auth and configure an SMS provider (Twilio, MessageBird, Vonage, or Textlocal) in Supabase Auth Settings.`
          : raw;
        setOtpError(hint);
        pushToast('error', 'OTP Delivery Error', hint);
      } else {
        pushToast('error', 'Authentication Error', raw);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[80vh] flex items-center justify-center py-6 px-2">
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md glass-card rounded-3xl p-6 sm:p-8 shadow-card border border-white/10"
      >
        <div className="flex flex-col items-center text-center mb-6">
          <BrandLogo size="lg" />
          <p className="text-sm text-slate-400 mt-3">
            {mode === 'login' && 'Sign in to join 12-seat voice rooms & social arenas.'}
            {mode === 'register' && 'Create your unique player profile on Welcome_game.'}
            {mode === 'phone' && 'SMS OTP login with +91 Indian mobile formatting.'}
            {mode === 'reset' && 'Recover access to your account securely.'}
          </p>
        </div>

        {/* Tabs */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-obsidian-900/90 border border-white/5 mb-6">
          {([
            ['login', 'Email Login'],
            ['register', 'Register'],
            ['phone', 'Phone OTP'],
          ] as [Mode, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setMode(key);
                setOtpError(null);
              }}
              className={`py-2 rounded-xl text-xs font-semibold transition-all ${
                mode === key ? 'bg-brand-violet text-white shadow-glow' : 'text-slate-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {!isConfigured && (
          <div className="mb-5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 leading-relaxed">
            Supabase Auth is not connected yet. Add <code>VITE_SUPABASE_URL</code> and{' '}
            <code>VITE_SUPABASE_ANON_KEY</code> in <code>.env.local</code>. Real SMS OTP also requires enabling Phone Auth and connecting an SMS provider inside Supabase Dashboard.
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  placeholder="Unique username (letters, numbers, _)"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-violet"
                  required
                />
              </div>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  placeholder="Display name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-violet"
                  required
                />
              </div>
            </>
          )}

          {(mode === 'login' || mode === 'register' || mode === 'reset') && (
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
              <input
                type="email"
                placeholder="Email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-violet"
                required
              />
            </div>
          )}

          {(mode === 'login' || mode === 'register') && (
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
              <input
                type="password"
                placeholder={mode === 'register' ? 'Password (min 8 characters)' : 'Password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-violet"
                required
              />
            </div>
          )}

          {mode === 'phone' && (
            <>
              <div className="space-y-1.5">
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="tel"
                    placeholder="+919876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    disabled={otpSent}
                    className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-brand-violet disabled:opacity-60"
                    required
                  />
                </div>
                <p className="text-[11px] text-slate-400 px-1">
                  Indian 10-digit numbers automatically format with <code>+91</code>.
                </p>
              </div>

              {otpSent && (
                <>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="Enter 6-digit OTP"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="w-full pl-10 pr-4 py-3 rounded-xl bg-obsidian-900 border border-white/10 text-sm tracking-[0.25em] font-mono text-white placeholder:text-slate-500 placeholder:tracking-normal focus:outline-none focus:border-brand-violet"
                      required
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs px-1">
                    <button
                      type="button"
                      onClick={() => {
                        setOtpSent(false);
                        setOtp('');
                        setOtpError(null);
                      }}
                      className="inline-flex items-center gap-1 text-slate-400 hover:text-white"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Change Number
                    </button>
                    <button
                      type="button"
                      disabled={resendCooldown > 0 || submitting}
                      onClick={async () => {
                        setSubmitting(true);
                        try {
                          await sendOtp();
                        } catch (err) {
                          setOtpError((err as Error).message);
                        } finally {
                          setSubmitting(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-brand-cyan disabled:text-slate-500"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}
                    </button>
                  </div>
                </>
              )}

              {otpError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 leading-relaxed">
                  {otpError}
                </div>
              )}
            </>
          )}

          <button
            type="submit"
            disabled={submitting || (mode === 'phone' && !otpSent && resendCooldown > 0)}
            className="w-full py-3 rounded-xl bg-brand-gradient text-sm font-semibold text-white shadow-glow hover:opacity-95 transition-opacity flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {submitting
              ? 'Please wait…'
              : mode === 'login'
              ? 'Sign In'
              : mode === 'register'
              ? 'Create Account'
              : mode === 'phone'
              ? otpSent
                ? 'Verify 6-Digit OTP'
                : resendCooldown > 0
                ? `Wait ${resendCooldown}s`
                : 'Send OTP Code'
              : 'Send Recovery Email'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between text-xs text-slate-400">
          {mode === 'login' ? (
            <button type="button" onClick={() => setMode('reset')} className="hover:text-brand-cyan transition-colors">
              Forgot password?
            </button>
          ) : (
            <button type="button" onClick={() => setMode('login')} className="hover:text-brand-cyan transition-colors">
              Use Email Login (Fallback)
            </button>
          )}
          <span className="inline-flex items-center gap-1 text-emerald-400/90">
            <ShieldCheck className="w-3.5 h-3.5" /> Encrypted Auth
          </span>
        </div>
      </motion.div>
    </div>
  );
}
