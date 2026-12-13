import type { CoinPackage, GiftItem, VipTier } from '@/types/database';

// Static fallback catalogue metadata used ONLY for displaying UI before Supabase responds.
// Real purchases, coin balances, and gifts are ALWAYS validated & charged by the backend.
export const DEFAULT_COIN_PACKAGES: CoinPackage[] = [
  { id: 'pkg-100', name: 'Starter Pack', coins: 100, bonus_coins: 0, price_inr_paise: 4900, google_play_product_id: 'wg_coins_100', is_popular: false, is_active: true, sort_order: 1 },
  { id: 'pkg-500', name: 'Gamer Pack', coins: 500, bonus_coins: 0, price_inr_paise: 19900, google_play_product_id: 'wg_coins_500', is_popular: true, is_active: true, sort_order: 2 },
  { id: 'pkg-1200', name: 'Pro Pack', coins: 1200, bonus_coins: 0, price_inr_paise: 39900, google_play_product_id: 'wg_coins_1200', is_popular: false, is_active: true, sort_order: 3 },
  { id: 'pkg-3500', name: 'Elite Pack', coins: 3500, bonus_coins: 0, price_inr_paise: 99900, google_play_product_id: 'wg_coins_3500', is_popular: false, is_active: true, sort_order: 4 },
  { id: 'pkg-8000', name: 'Legend Pack', coins: 8000, bonus_coins: 0, price_inr_paise: 199900, google_play_product_id: 'wg_coins_8000', is_popular: false, is_active: true, sort_order: 5 },
];

export const DEFAULT_VIP_TIERS: VipTier[] = [
  { level: 1, name: 'VIP 1 · Bronze Nova', badge_color: '#cd7f32', frame_style: 'ring-amber-600/80', monthly_price_inr_paise: 14900, google_play_product_id: 'wg_vip_1', coin_bonus_percent: 5, perks: ['Bronze Nova profile badge', 'Custom chat color', 'VIP 1 welcome effect'] },
  { level: 2, name: 'VIP 2 · Silver Pulse', badge_color: '#cbd5e1', frame_style: 'ring-slate-300/80', monthly_price_inr_paise: 29900, google_play_product_id: 'wg_vip_2', coin_bonus_percent: 10, perks: ['Silver Pulse frame', 'Unlock VIP gifts', 'Priority seat request'] },
  { level: 3, name: 'VIP 3 · Gold Apex', badge_color: '#fbbf24', frame_style: 'ring-amber-400', monthly_price_inr_paise: 59900, google_play_product_id: 'wg_vip_3', coin_bonus_percent: 15, perks: ['Gold Apex animated frame', 'Exclusive room themes', '15% bonus free coins on events'] },
  { level: 4, name: 'VIP 4 · Violet Sovereign', badge_color: '#a855f7', frame_style: 'ring-purple-400', monthly_price_inr_paise: 99900, google_play_product_id: 'wg_vip_4', coin_bonus_percent: 20, perks: ['Sovereign animated entrance', 'Exclusive luxury gifts', 'VIP support channel'] },
  { level: 5, name: 'VIP 5 · Mythic Crown', badge_color: '#22d3ee', frame_style: 'ring-cyan-300', monthly_price_inr_paise: 199900, google_play_product_id: 'wg_vip_5', coin_bonus_percent: 30, perks: ['Mythic Crown aura', 'All room decorations unlocked', 'Global entrance banner'] },
];

export const DEFAULT_GIFTS: GiftItem[] = [
  { id: 'gift-rose', slug: 'crimson_rose', name: 'Crimson Rose', category: 'classic', icon_key: 'rose', animation_key: 'float_petals', coin_cost: 5, xp_value: 5, min_vip_level: 0, is_active: true, sort_order: 1 },
  { id: 'gift-heart', slug: 'neon_heart', name: 'Neon Heart', category: 'classic', icon_key: 'heart', animation_key: 'pulse_hearts', coin_cost: 15, xp_value: 15, min_vip_level: 0, is_active: true, sort_order: 2 },
  { id: 'gift-star', slug: 'arcade_star', name: 'Arcade Star', category: 'classic', icon_key: 'star', animation_key: 'starburst', coin_cost: 30, xp_value: 30, min_vip_level: 0, is_active: true, sort_order: 3 },
  { id: 'gift-diamond', slug: 'crystal_diamond', name: 'Crystal Diamond', category: 'luxury', icon_key: 'diamond', animation_key: 'prism_flash', coin_cost: 100, xp_value: 120, min_vip_level: 0, is_active: true, sort_order: 4 },
  { id: 'gift-car', slug: 'turbo_hypercar', name: 'Turbo Hypercar', category: 'animated', icon_key: 'car', animation_key: 'speed_drive', coin_cost: 500, xp_value: 600, min_vip_level: 1, is_active: true, sort_order: 5 },
  { id: 'gift-crown', slug: 'royal_crown', name: 'Royal Crown', category: 'vip', icon_key: 'crown', animation_key: 'crown_drop', coin_cost: 999, xp_value: 1250, min_vip_level: 2, is_active: true, sort_order: 6 },
  { id: 'gift-phoenix', slug: 'galaxy_phoenix', name: 'Galaxy Phoenix', category: 'animated', icon_key: 'flame', animation_key: 'phoenix_rise', coin_cost: 2500, xp_value: 3500, min_vip_level: 3, is_active: true, sort_order: 7 },
];

export const DAILY_STREAK_REWARDS = [
  { day: 1, coins: 20, xp: 25 },
  { day: 2, coins: 30, xp: 50 },
  { day: 3, coins: 45, xp: 75 },
  { day: 4, coins: 60, xp: 100 },
  { day: 5, coins: 80, xp: 125 },
  { day: 6, coins: 100, xp: 150 },
  { day: 7, coins: 150, xp: 175 },
];
