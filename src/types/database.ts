export type RoomCategory = 'social' | 'gaming' | 'music' | 'chill' | 'pk_battle' | 'trivia';
export type RoomVisibility = 'public' | 'private' | 'password';
export type RoomRole = 'host' | 'co_host' | 'speaker' | 'listener';
export type PaymentProvider = 'razorpay' | 'google_play';

export interface PublicProfile {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  bio: string;
  country: string;
  status: 'online' | 'in_room' | 'offline';
  last_seen_at: string;
  vip_level: number;
  created_at: string;
}

export interface Profile extends PublicProfile {
  phone?: string | null;
  is_banned: boolean;
  ban_reason?: string | null;
  suspended_until?: string | null;
  global_muted_until?: string | null;
  admin_notes?: string | null;
}

export interface AdminDashboardCounts {
  total_users: number;
  online_users: number;
  banned_users: number;
  active_rooms: number;
  total_payments: number;
  successful_payments: number;
  pending_payments: number;
  revenue_paise: number;
  total_reports: number;
}

export interface Wallet {
  user_id: string;
  free_coins: number;
  paid_coins: number;
  updated_at: string;
}

export interface WalletTransaction {
  id: string;
  user_id: string;
  tx_type:
    | 'daily_reward'
    | 'mission_reward'
    | 'promo_reward'
    | 'purchase'
    | 'gift_spend'
    | 'vip_purchase'
    | 'admin_adjustment'
    | 'refund_reversal';
  coin_type: 'free' | 'paid';
  amount: number;
  balance_after: number;
  description: string;
  created_at: string;
}

export interface Room {
  id: string;
  host_id: string;
  title: string;
  description: string;
  announcement: string;
  category: RoomCategory;
  visibility: RoomVisibility;
  max_participants: number;
  status: 'live' | 'ended';
  livekit_room_name: string;
  theme: string;
  is_trending: boolean;
  participant_count: number;
  created_at: string;
  host?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
}

export interface RoomParticipant {
  id: string;
  room_id: string;
  user_id: string;
  role: RoomRole;
  seat_number: number | null;
  is_muted: boolean;
  is_hand_raised: boolean;
  joined_at: string;
  profile?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
}

export interface RoomMessage {
  id: string;
  room_id: string;
  sender_id: string | null;
  kind: 'chat' | 'system' | 'gift';
  content: string;
  created_at: string;
  sender?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
}

export interface GiftItem {
  id: string;
  slug: string;
  name: string;
  category: 'classic' | 'luxury' | 'vip' | 'animated';
  icon_key: string;
  animation_key: string;
  coin_cost: number;
  xp_value: number;
  min_vip_level: number;
  is_active: boolean;
  sort_order: number;
}

export interface CoinPackage {
  id: string;
  name: string;
  coins: number;
  bonus_coins: number;
  price_inr_paise: number;
  google_play_product_id: string | null;
  is_popular: boolean;
  is_active: boolean;
  sort_order: number;
}

export interface VipTier {
  level: number;
  name: string;
  badge_color: string;
  frame_style: string;
  monthly_price_inr_paise: number;
  google_play_product_id: string | null;
  perks: string[];
  coin_bonus_percent: number;
}

export interface PkBattle {
  id: string;
  room_id: string | null;
  host_a_id: string;
  host_b_id: string;
  status: 'invited' | 'active' | 'completed' | 'cancelled';
  duration_seconds: number;
  host_a_score: number;
  host_b_score: number;
  winner_id: string | null;
  started_at: string | null;
  ends_at: string | null;
  created_at: string;
  host_a?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
  host_b?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
}

export interface DirectMessage {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string;
  read_at: string | null;
  created_at: string;
}

export interface AppNotification {
  id: string;
  user_id: string;
  type: 'gift' | 'friend_request' | 'message' | 'pk_invite' | 'reward' | 'vip' | 'system';
  title: string;
  body: string;
  data: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
}

export type ReportCategory =
  | 'abusive_language'
  | 'harassment'
  | 'threats'
  | 'spam'
  | 'inappropriate_behaviour'
  | 'fake_account'
  | 'other';

export interface ReportItem {
  id: string;
  reporter_id: string;
  reported_user_id: string | null;
  room_id: string | null;
  category?: ReportCategory;
  reason: string;
  details: string;
  status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
  admin_note: string | null;
  created_at: string;
}

export interface PaymentOrder {
  id: string;
  user_id: string;
  package_id: string | null;
  provider: PaymentProvider;
  payment_method?: string;
  provider_order_id: string;
  provider_payment_id: string | null;
  qr_code_id?: string | null;
  qr_image_url?: string | null;
  qr_expires_at?: string | null;
  status: 'created' | 'paid' | 'failed' | 'refunded' | 'revoked';
  refund_status?: 'none' | 'requested' | 'refunded';
  amount_paise: number;
  currency: string;
  coins_to_credit: number;
  verified_at: string | null;
  created_at: string;
  coin_packages?: { name: string } | null;
}

export interface AdminAuditLog {
  id: string;
  actor_id: string | null;
  target_user_id: string | null;
  room_id: string | null;
  action: string;
  reason: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface LeaderboardEntry {
  user_id: string;
  xp: number;
  level: number;
  gifts_sent_count: number;
  gifts_received_count: number;
  coins_spent_total: number;
  profile?: Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_url' | 'vip_level'>;
}
