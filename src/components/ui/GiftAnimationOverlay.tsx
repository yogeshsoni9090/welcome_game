import { AnimatePresence, motion } from 'framer-motion';
import { Crown, Car, Diamond, Flame, Heart, Flower2, Star } from 'lucide-react';

export interface ActiveGiftEffect {
  id: string;
  giftName: string;
  iconKey: string;
  senderName: string;
  receiverName: string;
  quantity: number;
}

export function GiftIcon({ iconKey, className = 'w-6 h-6' }: { iconKey: string; className?: string }) {
  switch (iconKey) {
    case 'rose':
      return <Flower2 className={`${className} text-rose-400`} />;
    case 'heart':
      return <Heart className={`${className} text-pink-400 fill-pink-400/30`} />;
    case 'star':
      return <Star className={`${className} text-amber-300 fill-amber-300/30`} />;
    case 'diamond':
      return <Diamond className={`${className} text-cyan-300`} />;
    case 'car':
      return <Car className={`${className} text-violet-300`} />;
    case 'crown':
      return <Crown className={`${className} text-amber-400 fill-amber-400/30`} />;
    case 'flame':
      return <Flame className={`${className} text-orange-400 fill-orange-400/30`} />;
    default:
      return <Star className={`${className} text-brand-gold`} />;
  }
}

export function GiftAnimationOverlay({ effect }: { effect: ActiveGiftEffect | null }) {
  return (
    <AnimatePresence>
      {effect && (
        <motion.div
          key={effect.id}
          initial={{ opacity: 0, scale: 0.6, y: 40 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 1.25, y: -40 }}
          transition={{ duration: 0.45, ease: 'easeOut' }}
          className="fixed inset-x-0 top-24 z-50 flex justify-center pointer-events-none px-4"
        >
          <div className="glass-panel rounded-3xl px-6 py-4 flex items-center gap-4 border border-brand-gold/40 shadow-glow-gold bg-obsidian-900/90">
            <motion.div
              animate={{ rotate: [0, -10, 10, 0], scale: [1, 1.2, 1] }}
              transition={{ duration: 0.7, repeat: 1 }}
              className="w-14 h-14 rounded-2xl bg-brand-gold/15 flex items-center justify-center border border-brand-gold/30"
            >
              <GiftIcon iconKey={effect.iconKey} className="w-8 h-8" />
            </motion.div>
            <div>
              <p className="text-xs uppercase tracking-widest text-brand-gold font-semibold">Virtual Gift</p>
              <p className="text-base font-display font-bold text-white">
                {effect.senderName} <span className="text-slate-400 font-normal">sent</span>{' '}
                {effect.quantity}× {effect.giftName}
              </p>
              <p className="text-xs text-slate-300">to {effect.receiverName}</p>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
