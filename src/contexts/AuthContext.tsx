import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { Profile, Wallet } from '@/types/database';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  wallet: Wallet | null;
  userLevel: number;
  userXp: number;
  isAdmin: boolean;
  adminRole: string | null;
  adminError: string | null;
  loading: boolean;
  isConfigured: boolean;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (params: { email: string; password: string; username: string; displayName: string }) => Promise<void>;
  signInWithPhoneOtp: (phone: string) => Promise<void>;
  verifyPhoneOtp: (phone: string, token: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  refreshWallet: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [userLevel, setUserLevel] = useState(1);
  const [userXp, setUserXp] = useState(0);
  const [adminRole, setAdminRole] = useState<string | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const activeUidRef = useRef<string | null>(null);

  const clearUserState = useCallback(() => {
    activeUidRef.current = null;
    setProfile(null);
    setWallet(null);
    setAdminRole(null);
    setAdminError(null);
    setUserLevel(1);
    setUserXp(0);
  }, []);

  const loadUserData = useCallback(async (uid: string) => {
    if (!isSupabaseConfigured) return;
    activeUidRef.current = uid;

    try {
      const [profileRes, privateRes, walletRes, levelRes, adminRes] = await Promise.all([
        supabase
          .from('profiles')
          .select('id, username, display_name, avatar_url, bio, country, status, last_seen_at, vip_level, created_at')
          .eq('id', uid)
          .maybeSingle(),
        supabase.rpc('get_my_private_profile'),
        supabase.from('wallets').select('user_id, free_coins, paid_coins, updated_at').eq('user_id', uid).maybeSingle(),
        supabase.from('user_levels').select('level, xp').eq('user_id', uid).maybeSingle(),
        supabase.from('admin_roles').select('role').eq('user_id', uid).maybeSingle(),
      ]);

      // Ignore stale responses if the user signed out or switched accounts mid-flight
      if (activeUidRef.current !== uid) return;

      if (profileRes.error) {
        console.error('[Welcome_game Auth] Failed to load profile:', profileRes.error.message);
      } else if (profileRes.data) {
        const priv = Array.isArray(privateRes.data) ? privateRes.data[0] : privateRes.data;
        setProfile({
          ...(profileRes.data as Omit<Profile, 'is_banned'>),
          phone: priv?.phone ?? null,
          is_banned: Boolean(priv?.is_banned),
          ban_reason: priv?.ban_reason ?? null,
          suspended_until: priv?.suspended_until ?? null,
          global_muted_until: priv?.global_muted_until ?? null,
        });
      } else {
        setProfile(null);
      }

      if (walletRes.error) {
        console.error('[Welcome_game Auth] Failed to load wallet:', walletRes.error.message);
      } else {
        setWallet((walletRes.data as Wallet) ?? null);
      }

      if (levelRes.error) {
        console.error('[Welcome_game Auth] Failed to load level:', levelRes.error.message);
      } else if (levelRes.data) {
        setUserLevel(levelRes.data.level);
        setUserXp(levelRes.data.xp);
      }

      if (adminRes.error) {
        console.error('[Welcome_game Auth] Failed to verify admin role:', adminRes.error.message);
        setAdminError(adminRes.error.message);
        setAdminRole(null);
      } else {
        setAdminError(null);
        setAdminRole(adminRes.data?.role ?? null);
      }
    } catch (err) {
      if (activeUidRef.current !== uid) return;
      const msg = (err as Error).message || 'Unknown error loading account data';
      console.error('[Welcome_game Auth] loadUserData exception:', msg);
      setAdminError(msg);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let mounted = true;

    const initSession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) {
          console.error('[Welcome_game Auth] getSession error:', error.message);
        }
        if (!mounted) return;
        const currentSession = data.session ?? null;
        setSession(currentSession);
        setUser(currentSession?.user ?? null);
        if (currentSession?.user) {
          await loadUserData(currentSession.user.id);
        } else {
          clearUserState();
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };

    initSession();

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      setUser(nextSession?.user ?? null);

      if (nextSession?.user) {
        // Defer DB queries outside the auth callback to prevent Supabase JS v2 lock deadlocks
        const uid = nextSession.user.id;
        window.setTimeout(() => {
          if (mounted) {
            loadUserData(uid).finally(() => {
              if (mounted) setLoading(false);
            });
          }
        }, 0);
      } else if (event === 'SIGNED_OUT' || !nextSession) {
        clearUserState();
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [loadUserData, clearUserState]);

  const signInWithEmail = async (email: string, password: string) => {
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured. Add credentials to .env.local.');
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    if (data.session) {
      setSession(data.session);
      setUser(data.session.user);
      await loadUserData(data.session.user.id);
    }
  };

  const signUpWithEmail = async ({
    email,
    password,
    username,
    displayName,
  }: {
    email: string;
    password: string;
    username: string;
    displayName: string;
  }) => {
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured. Add credentials to .env.local.');
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { username, display_name: displayName },
      },
    });
    if (error) throw error;
    if (data.session) {
      setSession(data.session);
      setUser(data.session.user);
      await loadUserData(data.session.user.id);
    }
  };

  const signInWithPhoneOtp = async (phone: string) => {
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured. Add credentials to .env.local.');
    const { error } = await supabase.auth.signInWithOtp({ phone });
    if (error) throw error;
  };

  const verifyPhoneOtp = async (phone: string, token: string) => {
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.auth.verifyOtp({ phone, token, type: 'sms' });
    if (error) throw error;
    if (data.session) {
      setSession(data.session);
      setUser(data.session.user);
      await loadUserData(data.session.user.id);
    }
  };

  const resetPassword = async (email: string) => {
    if (!isSupabaseConfigured) throw new Error('Supabase is not configured.');
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth?mode=reset`,
    });
    if (error) throw error;
  };

  const signOut = async () => {
    if (!isSupabaseConfigured) return;
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
    clearUserState();
  };

  const refreshProfile = async () => {
    if (user) await loadUserData(user.id);
  };

  const refreshWallet = async () => {
    if (!user || !isSupabaseConfigured) return;
    const { data } = await supabase.from('wallets').select('*').eq('user_id', user.id).maybeSingle();
    if (data) setWallet(data as Wallet);
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        profile,
        wallet,
        userLevel,
        userXp,
        isAdmin: Boolean(adminRole),
        adminRole,
        adminError,
        loading,
        isConfigured: isSupabaseConfigured,
        signInWithEmail,
        signUpWithEmail,
        signInWithPhoneOtp,
        verifyPhoneOtp,
        resetPassword,
        signOut,
        refreshProfile,
        refreshWallet,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
