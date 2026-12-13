import type { ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Home,
  Compass,
  PlusCircle,
  MessageSquare,
  User,
  Coins,
  Crown,
  Swords,
  Gift,
  Trophy,
  ShieldAlert,
  Bell,
  LogIn,
} from 'lucide-react';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { Avatar, VipBadge } from '@/components/ui/Avatar';
import { BackendBanner } from './BackendBanner';
import { useAuth } from '@/contexts/AuthContext';
import { cn, formatCoins } from '@/lib/utils';

const SIDEBAR_LINKS = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/discover', label: 'Discover Rooms', icon: Compass },
  { to: '/create-room', label: 'Create Room', icon: PlusCircle },
  { to: '/messages', label: 'Messages', icon: MessageSquare },
  { to: '/wallet', label: 'Wallet & Coins', icon: Coins },
  { to: '/vip', label: 'VIP Club', icon: Crown },
  { to: '/pk-battles', label: 'PK Battles', icon: Swords },
  { to: '/rewards', label: 'Daily Rewards', icon: Gift },
  { to: '/leaderboard', label: 'Rankings', icon: Trophy },
  { to: '/profile', label: 'Profile', icon: User },
];

const BOTTOM_NAV = [
  { to: '/', label: 'Home', icon: Home },
  { to: '/discover', label: 'Discover', icon: Compass },
  { to: '/create-room', label: 'Create', icon: PlusCircle, highlight: true },
  { to: '/messages', label: 'Messages', icon: MessageSquare },
  { to: '/profile', label: 'Profile', icon: User },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { user, profile, wallet, isAdmin } = useAuth();
  const location = useLocation();
  const totalCoins = (wallet?.free_coins ?? 0) + (wallet?.paid_coins ?? 0);

  return (
    <div className="min-h-screen bg-obsidian-950 text-white flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 border-r border-white/5 bg-obsidian-900/70 sticky top-0 h-screen">
        <div className="p-5 border-b border-white/5">
          <Link to="/">
            <BrandLogo />
          </Link>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {SIDEBAR_LINKS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all',
                  isActive
                    ? 'bg-brand-violet/20 text-white border border-brand-violet/35 shadow-glow'
                    : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent',
                )
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}

          {isAdmin && (
            <NavLink
              to="/admin"
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all mt-3',
                  isActive
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                    : 'text-rose-300/80 hover:text-rose-200 hover:bg-rose-500/10 border border-transparent',
                )
              }
            >
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Admin Dashboard</span>
            </NavLink>
          )}
        </nav>

        <div className="p-4 border-t border-white/5">
          {user ? (
            <Link to="/profile" className="flex items-center gap-3 p-2 rounded-xl hover:bg-white/5 transition-colors">
              <Avatar
                src={profile?.avatar_url}
                name={profile?.display_name || user.email || 'Player'}
                size="sm"
                vipLevel={profile?.vip_level ?? 0}
                status="online"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold truncate">
                  {profile?.display_name || user.email?.split('@')[0] || 'Player'}
                </p>
                <p className="text-xs text-slate-400 truncate">
                  {profile?.username ? `@${profile.username}` : user.email || 'Signed in'}
                </p>
              </div>
            </Link>
          ) : (
            <Link
              to="/auth"
              className="flex items-center justify-center gap-2 w-full py-2.5 rounded-xl bg-brand-gradient text-sm font-semibold shadow-glow hover:opacity-95 transition-opacity"
            >
              <LogIn className="w-4 h-4" />
              Sign In / Join
            </Link>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-16 px-4 lg:px-6 flex items-center justify-between border-b border-white/5 glass-panel pt-safe">
          <div className="lg:hidden">
            <Link to="/">
              <BrandLogo size="sm" />
            </Link>
          </div>
          <div className="hidden lg:flex items-center gap-2 text-sm text-slate-400">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>Welcome_game Live Arena</span>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              to="/wallet"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-obsidian-800 border border-brand-gold/30 hover:border-brand-gold/60 transition-colors"
            >
              <Coins className="w-4 h-4 text-brand-gold" />
              <span className="text-xs font-bold text-amber-200">{formatCoins(totalCoins)}</span>
            </Link>

            {profile && profile.vip_level > 0 && (
              <Link to="/vip" className="hidden sm:inline-flex">
                <VipBadge level={profile.vip_level} />
              </Link>
            )}

            <Link
              to="/notifications"
              className="p-2 rounded-full bg-obsidian-800/80 border border-white/10 text-slate-300 hover:text-white hover:border-brand-violet/40 transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
            </Link>

            {user ? (
              <Link to="/profile" className="lg:hidden">
                <Avatar src={profile?.avatar_url} name={profile?.display_name || user.email || 'U'} size="xs" vipLevel={profile?.vip_level} />
              </Link>
            ) : (
              <Link
                to="/auth"
                className="px-3.5 py-1.5 rounded-full bg-brand-gradient text-xs font-semibold shadow-glow hover:opacity-95 transition-opacity"
              >
                Sign In
              </Link>
            )}
          </div>
        </header>

        <BackendBanner />

        <main className="flex-1 px-4 py-5 lg:px-6 lg:py-6 pb-24 lg:pb-8 max-w-7xl w-full mx-auto">
          {children}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 glass-panel border-t border-white/10 pb-safe">
          <div className="grid grid-cols-5 h-16 items-center">
            {BOTTOM_NAV.map(({ to, label, icon: Icon, highlight }) => {
              const active = to === '/' ? location.pathname === '/' : location.pathname.startsWith(to);
              return (
                <Link
                  key={to}
                  to={to}
                  className={cn(
                    'flex flex-col items-center justify-center gap-1 transition-colors',
                    active ? 'text-brand-cyan' : 'text-slate-400 hover:text-white',
                  )}
                >
                  {highlight ? (
                    <span className="w-10 h-10 -mt-5 rounded-2xl bg-brand-gradient flex items-center justify-center shadow-glow border border-white/20">
                      <Icon className="w-5 h-5 text-white" />
                    </span>
                  ) : (
                    <Icon className="w-5 h-5" />
                  )}
                  <span className={cn('text-[10px] font-medium', highlight && 'mt-0.5')}>{label}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}
