import { cn } from '@/lib/utils';

interface AvatarProps {
  src?: string | null;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  vipLevel?: number;
  status?: 'online' | 'in_room' | 'offline';
  speaking?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: 'w-7 h-7 text-[10px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-base',
  xl: 'w-20 h-20 text-xl',
};

const VIP_RING: Record<number, string> = {
  1: 'ring-2 ring-amber-600/90',
  2: 'ring-2 ring-slate-300/90',
  3: 'ring-2 ring-amber-400 shadow-glow-gold',
  4: 'ring-2 ring-purple-400 shadow-glow',
  5: 'ring-2 ring-cyan-300 shadow-glow-cyan',
};

export function Avatar({ src, name, size = 'md', vipLevel = 0, status, speaking, className }: AvatarProps) {
  const initials = name
    .split(/\s+/)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className={cn('relative inline-flex shrink-0', className)}>
      <div
        className={cn(
          'rounded-full overflow-hidden flex items-center justify-center font-display font-bold bg-gradient-to-br from-brand-violet/80 to-brand-cyan/60 text-white border border-white/10',
          SIZE_MAP[size],
          vipLevel > 0 && VIP_RING[vipLevel],
          speaking && 'speaking-ring ring-2 ring-brand-cyan',
        )}
      >
        {src ? (
          <img src={src} alt={name} className="w-full h-full object-cover" loading="lazy" />
        ) : (
          <span>{initials || 'WG'}</span>
        )}
      </div>
      {status && (
        <span
          className={cn(
            'absolute bottom-0 right-0 rounded-full border-2 border-obsidian-950',
            size === 'xs' || size === 'sm' ? 'w-2.5 h-2.5' : 'w-3 h-3',
            status === 'online' && 'bg-emerald-400',
            status === 'in_room' && 'bg-brand-cyan',
            status === 'offline' && 'bg-slate-500',
          )}
        />
      )}
    </div>
  );
}

export function VipBadge({ level }: { level: number }) {
  if (level <= 0) return null;
  const styles: Record<number, string> = {
    1: 'bg-amber-700/30 text-amber-300 border-amber-600/40',
    2: 'bg-slate-400/20 text-slate-200 border-slate-300/40',
    3: 'bg-amber-500/25 text-amber-200 border-amber-400/50',
    4: 'bg-purple-500/25 text-purple-200 border-purple-400/50',
    5: 'bg-cyan-500/25 text-cyan-200 border-cyan-300/60',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider border uppercase',
        styles[level] || styles[1],
      )}
    >
      VIP {level}
    </span>
  );
}
