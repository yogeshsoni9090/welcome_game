-- =============================================================================
-- Welcome_game: 0001_initial_schema.sql
-- Production PostgreSQL Schema for Supabase
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. PROFILES (extends auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text UNIQUE NOT NULL CHECK (char_length(username) BETWEEN 3 AND 24 AND username ~ '^[a-zA-Z0-9_]+$'),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  avatar_url text,
  bio text DEFAULT '' CHECK (char_length(bio) <= 240),
  country text DEFAULT 'IN',
  status text NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'in_room', 'offline')),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  vip_level integer NOT NULL DEFAULT 0 CHECK (vip_level BETWEEN 0 AND 5),
  is_banned boolean NOT NULL DEFAULT false,
  ban_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profiles_username ON public.profiles(lower(username));
CREATE INDEX IF NOT EXISTS idx_profiles_status ON public.profiles(status);

-- -----------------------------------------------------------------------------
-- 2. ADMIN ROLES
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_roles (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('super_admin', 'moderator', 'finance_admin')),
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 3. USER LEVELS & XP
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_levels (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  xp bigint NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level integer NOT NULL DEFAULT 1 CHECK (level >= 1),
  gifts_sent_count integer NOT NULL DEFAULT 0 CHECK (gifts_sent_count >= 0),
  gifts_received_count integer NOT NULL DEFAULT 0 CHECK (gifts_received_count >= 0),
  coins_spent_total bigint NOT NULL DEFAULT 0 CHECK (coins_spent_total >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_levels_xp ON public.user_levels(xp DESC);
CREATE INDEX IF NOT EXISTS idx_user_levels_coins_spent ON public.user_levels(coins_spent_total DESC);

-- -----------------------------------------------------------------------------
-- 4. WALLETS & IMMUTABLE LEDGER (NON-TRANSFERABLE, NON-REDEEMABLE)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wallets (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  free_coins bigint NOT NULL DEFAULT 0 CHECK (free_coins >= 0),
  paid_coins bigint NOT NULL DEFAULT 0 CHECK (paid_coins >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tx_type text NOT NULL CHECK (tx_type IN (
    'daily_reward', 'mission_reward', 'promo_reward',
    'purchase', 'gift_spend', 'vip_purchase', 'admin_adjustment', 'refund_reversal'
  )),
  coin_type text NOT NULL CHECK (coin_type IN ('free', 'paid')),
  amount bigint NOT NULL CHECK (amount <> 0),
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  reference_type text,
  reference_id text,
  idempotency_key text UNIQUE,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wallet_tx_user_created ON public.wallet_transactions(user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 5. ROOMS & PARTICIPANTS (MAX 12 SEATS)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
  announcement text NOT NULL DEFAULT 'Welcome! Be respectful and enjoy the voice chat.' CHECK (char_length(announcement) <= 300),
  category text NOT NULL DEFAULT 'social' CHECK (category IN ('social', 'gaming', 'music', 'chill', 'pk_battle', 'trivia')),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private', 'password')),
  password_hash text,
  max_participants integer NOT NULL DEFAULT 12 CHECK (max_participants BETWEEN 2 AND 12),
  status text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended')),
  livekit_room_name text UNIQUE NOT NULL,
  theme text NOT NULL DEFAULT 'violet',
  is_trending boolean NOT NULL DEFAULT false,
  participant_count integer NOT NULL DEFAULT 0 CHECK (participant_count BETWEEN 0 AND 12),
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_rooms_status_trending ON public.rooms(status, is_trending DESC, participant_count DESC);
CREATE INDEX IF NOT EXISTS idx_rooms_host ON public.rooms(host_id);
CREATE INDEX IF NOT EXISTS idx_rooms_category ON public.rooms(category) WHERE status = 'live';

CREATE TABLE IF NOT EXISTS public.room_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'listener' CHECK (role IN ('host', 'co_host', 'speaker', 'listener')),
  seat_number integer CHECK (seat_number IS NULL OR (seat_number BETWEEN 1 AND 12)),
  is_muted boolean NOT NULL DEFAULT true,
  is_hand_raised boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  UNIQUE(room_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_room_seat_unique
  ON public.room_participants(room_id, seat_number)
  WHERE seat_number IS NOT NULL AND left_at IS NULL;

CREATE TABLE IF NOT EXISTS public.room_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'chat' CHECK (kind IN ('chat', 'system', 'gift')),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_room_messages_room_created ON public.room_messages(room_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 6. SOCIAL GRAPH: FRIENDSHIPS, FOLLOWS, BLOCKS, DIRECT MESSAGES
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.friendships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  friend_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id <> friend_id),
  UNIQUE(user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS public.follows (
  follower_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  following_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id <> following_id)
);

CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  receiver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1000),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> receiver_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_pair ON public.messages(sender_id, receiver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_receiver_unread ON public.messages(receiver_id) WHERE read_at IS NULL;

-- -----------------------------------------------------------------------------
-- 7. VIRTUAL GIFTS & TRANSACTIONS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('classic', 'luxury', 'vip', 'animated')),
  icon_key text NOT NULL,
  animation_key text NOT NULL,
  coin_cost integer NOT NULL CHECK (coin_cost > 0),
  xp_value integer NOT NULL DEFAULT 10 CHECK (xp_value >= 0),
  min_vip_level integer NOT NULL DEFAULT 0 CHECK (min_vip_level BETWEEN 0 AND 5),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 8. PK BATTLES
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pk_battles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  host_a_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  host_b_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'completed', 'cancelled')),
  duration_seconds integer NOT NULL DEFAULT 180 CHECK (duration_seconds BETWEEN 60 AND 900),
  host_a_score bigint NOT NULL DEFAULT 0 CHECK (host_a_score >= 0),
  host_b_score bigint NOT NULL DEFAULT 0 CHECK (host_b_score >= 0),
  winner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  started_at timestamptz,
  ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (host_a_id <> host_b_id)
);

CREATE INDEX IF NOT EXISTS idx_pk_battles_status ON public.pk_battles(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.gift_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gift_id uuid NOT NULL REFERENCES public.gifts(id) ON DELETE RESTRICT,
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  receiver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  pk_battle_id uuid REFERENCES public.pk_battles(id) ON DELETE SET NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
  total_coins bigint NOT NULL CHECK (total_coins > 0),
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gift_tx_sender ON public.gift_transactions(sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_tx_receiver ON public.gift_transactions(receiver_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 9. COIN PACKAGES & PAYMENT TABLES (RAZORPAY WEB + GOOGLE PLAY ANDROID)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.coin_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  coins integer NOT NULL CHECK (coins > 0),
  bonus_coins integer NOT NULL DEFAULT 0 CHECK (bonus_coins >= 0),
  price_inr_paise integer NOT NULL CHECK (price_inr_paise > 0),
  google_play_product_id text UNIQUE,
  is_popular boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  package_id uuid REFERENCES public.coin_packages(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('razorpay', 'google_play')),
  provider_order_id text UNIQUE NOT NULL,
  provider_payment_id text,
  purchase_token_hash text UNIQUE,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'refunded', 'revoked')),
  amount_paise integer NOT NULL CHECK (amount_paise >= 0),
  currency text NOT NULL DEFAULT 'INR',
  coins_to_credit integer NOT NULL CHECK (coins_to_credit > 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON public.payment_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON public.payment_orders(status);

CREATE TABLE IF NOT EXISTS public.payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'google_play')),
  event_id text UNIQUE NOT NULL,
  event_type text NOT NULL,
  order_id uuid REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 10. VIP TIERS & MEMBERSHIPS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vip_tiers (
  level integer PRIMARY KEY CHECK (level BETWEEN 1 AND 5),
  name text NOT NULL,
  badge_color text NOT NULL,
  frame_style text NOT NULL,
  monthly_price_inr_paise integer NOT NULL CHECK (monthly_price_inr_paise > 0),
  google_play_product_id text UNIQUE,
  perks jsonb NOT NULL DEFAULT '[]'::jsonb,
  coin_bonus_percent integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.vip_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vip_level integer NOT NULL REFERENCES public.vip_tiers(level),
  provider text NOT NULL CHECK (provider IN ('razorpay', 'google_play', 'admin')),
  provider_subscription_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'cancelled', 'revoked')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vip_memberships_user ON public.vip_memberships(user_id, status, expires_at DESC);

-- -----------------------------------------------------------------------------
-- 11. DAILY REWARDS, NOTIFICATIONS, REPORTS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reward_type text NOT NULL CHECK (reward_type IN ('daily_login', 'streak', 'mission', 'event')),
  reward_key text NOT NULL,
  coins_awarded integer NOT NULL CHECK (coins_awarded >= 0),
  xp_awarded integer NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  streak_day integer DEFAULT 1,
  claim_date date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, reward_type, reward_key, claim_date)
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('gift', 'friend_request', 'message', 'pk_invite', 'reward', 'vip', 'system')),
  title text NOT NULL,
  body text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS public.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reported_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  reason text NOT NULL,
  details text DEFAULT '' CHECK (char_length(details) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  admin_note text,
  resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reports_status ON public.reports(status, created_at DESC);
