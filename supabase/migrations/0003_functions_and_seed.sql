-- =============================================================================
-- Welcome_game: 0003_functions_and_seed.sql
-- Secure Transactional RPC Functions + Initial Catalogue Seed Data
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. AUTO-PROVISION PROFILE, WALLET & LEVEL ON USER SIGNUP
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  base_username text;
  final_username text;
BEGIN
  base_username := regexp_replace(split_part(COALESCE(NEW.email, 'player'), '@', 1), '[^a-zA-Z0-9_]', '', 'g');
  IF char_length(base_username) < 3 THEN
    base_username := 'player';
  END IF;
  final_username := left(base_username, 16) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 6);

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'username', final_username),
    COALESCE(NEW.raw_user_meta_data->>'display_name', 'New Player')
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.wallets (user_id, free_coins, paid_coins)
  VALUES (NEW.id, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_levels (user_id, xp, level)
  VALUES (NEW.id, 0, 1)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- -----------------------------------------------------------------------------
-- 2. ATOMIC SEND GIFT (Spends free coins first, then paid coins; updates XP & PK)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_virtual_gift(
  p_gift_id uuid,
  p_receiver_id uuid,
  p_room_id uuid DEFAULT NULL,
  p_pk_battle_id uuid DEFAULT NULL,
  p_quantity integer DEFAULT 1,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sender_id uuid := auth.uid();
  v_gift public.gifts%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_sender_vip integer;
  v_total_cost bigint;
  v_free_deduct bigint;
  v_paid_deduct bigint;
  v_tx_id uuid;
  v_new_xp bigint;
  v_new_level integer;
BEGIN
  IF v_sender_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_quantity < 1 OR p_quantity > 99 THEN
    RAISE EXCEPTION 'Quantity must be between 1 and 99';
  END IF;
  IF v_sender_id = p_receiver_id THEN
    RAISE EXCEPTION 'You cannot send a gift to yourself';
  END IF;

  -- Idempotency check
  IF p_idempotency_key IS NOT NULL THEN
    SELECT id INTO v_tx_id FROM public.gift_transactions WHERE idempotency_key = p_idempotency_key;
    IF v_tx_id IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'duplicate', 'transaction_id', v_tx_id);
    END IF;
  END IF;

  SELECT * INTO v_gift FROM public.gifts WHERE id = p_gift_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gift not found or inactive';
  END IF;

  SELECT vip_level INTO v_sender_vip FROM public.profiles WHERE id = v_sender_id;
  IF v_sender_vip < v_gift.min_vip_level THEN
    RAISE EXCEPTION 'Requires VIP % or higher', v_gift.min_vip_level;
  END IF;

  v_total_cost := v_gift.coin_cost::bigint * p_quantity::bigint;

  -- Lock wallet row FOR UPDATE to prevent race conditions / double spending
  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = v_sender_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found';
  END IF;

  IF (v_wallet.free_coins + v_wallet.paid_coins) < v_total_cost THEN
    RAISE EXCEPTION 'Insufficient coins';
  END IF;

  v_free_deduct := LEAST(v_wallet.free_coins, v_total_cost);
  v_paid_deduct := v_total_cost - v_free_deduct;

  UPDATE public.wallets
  SET
    free_coins = free_coins - v_free_deduct,
    paid_coins = paid_coins - v_paid_deduct,
    updated_at = now()
  WHERE user_id = v_sender_id
  RETURNING * INTO v_wallet;

  INSERT INTO public.gift_transactions (
    gift_id, sender_id, receiver_id, room_id, pk_battle_id, quantity, total_coins, idempotency_key
  ) VALUES (
    p_gift_id, v_sender_id, p_receiver_id, p_room_id, p_pk_battle_id, p_quantity, v_total_cost, p_idempotency_key
  )
  RETURNING id INTO v_tx_id;

  IF v_free_deduct > 0 THEN
    INSERT INTO public.wallet_transactions (
      user_id, tx_type, coin_type, amount, balance_after, reference_type, reference_id, idempotency_key, description
    ) VALUES (
      v_sender_id, 'gift_spend', 'free', -v_free_deduct, v_wallet.free_coins + v_wallet.paid_coins,
      'gift_transaction', v_tx_id::text,
      CASE WHEN p_idempotency_key IS NOT NULL THEN p_idempotency_key || ':free' ELSE NULL END,
      format('Sent %sx %s', p_quantity, v_gift.name)
    );
  END IF;

  IF v_paid_deduct > 0 THEN
    INSERT INTO public.wallet_transactions (
      user_id, tx_type, coin_type, amount, balance_after, reference_type, reference_id, idempotency_key, description
    ) VALUES (
      v_sender_id, 'gift_spend', 'paid', -v_paid_deduct, v_wallet.free_coins + v_wallet.paid_coins,
      'gift_transaction', v_tx_id::text,
      CASE WHEN p_idempotency_key IS NOT NULL THEN p_idempotency_key || ':paid' ELSE NULL END,
      format('Sent %sx %s', p_quantity, v_gift.name)
    );
  END IF;

  -- Update sender XP & level
  UPDATE public.user_levels
  SET
    xp = xp + (v_gift.xp_value::bigint * p_quantity::bigint),
    gifts_sent_count = gifts_sent_count + p_quantity,
    coins_spent_total = coins_spent_total + v_total_cost,
    level = GREATEST(1, floor(sqrt((xp + (v_gift.xp_value::bigint * p_quantity::bigint)) / 100.0))::integer + 1),
    updated_at = now()
  WHERE user_id = v_sender_id
  RETURNING xp, level INTO v_new_xp, v_new_level;

  UPDATE public.user_levels
  SET gifts_received_count = gifts_received_count + p_quantity, updated_at = now()
  WHERE user_id = p_receiver_id;

  -- Update active PK Battle score if applicable (backend validated)
  IF p_pk_battle_id IS NOT NULL THEN
    UPDATE public.pk_battles
    SET
      host_a_score = CASE WHEN host_a_id = p_receiver_id THEN host_a_score + v_total_cost ELSE host_a_score END,
      host_b_score = CASE WHEN host_b_id = p_receiver_id THEN host_b_score + v_total_cost ELSE host_b_score END
    WHERE id = p_pk_battle_id AND status = 'active' AND ends_at > now();
  END IF;

  -- Notify receiver
  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (
    p_receiver_id,
    'gift',
    'New Gift Received!',
    format('You received %sx %s!', p_quantity, v_gift.name),
    jsonb_build_object('gift_id', p_gift_id, 'sender_id', v_sender_id, 'quantity', p_quantity, 'room_id', p_room_id)
  );

  RETURN jsonb_build_object(
    'status', 'ok',
    'transaction_id', v_tx_id,
    'free_coins', v_wallet.free_coins,
    'paid_coins', v_wallet.paid_coins,
    'xp', v_new_xp,
    'level', v_new_level
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. CLAIM DAILY LOGIN REWARD (Prevents duplicate claims per day)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_daily_reward()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_today date := CURRENT_DATE;
  v_yesterday_streak integer := 0;
  v_streak integer;
  v_coins integer;
  v_xp integer;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_rewards
    WHERE user_id = v_user_id AND reward_type = 'daily_login' AND reward_key = 'login' AND claim_date = v_today
  ) THEN
    RAISE EXCEPTION 'Daily reward already claimed today';
  END IF;

  SELECT COALESCE(streak_day, 0) INTO v_yesterday_streak
  FROM public.user_rewards
  WHERE user_id = v_user_id AND reward_type = 'daily_login' AND reward_key = 'login' AND claim_date = v_today - 1
  LIMIT 1;

  v_streak := CASE WHEN v_yesterday_streak >= 7 THEN 1 ELSE v_yesterday_streak + 1 END;
  v_coins := CASE v_streak
    WHEN 1 THEN 20
    WHEN 2 THEN 30
    WHEN 3 THEN 45
    WHEN 4 THEN 60
    WHEN 5 THEN 80
    WHEN 6 THEN 100
    ELSE 150
  END;
  v_xp := v_streak * 25;

  INSERT INTO public.user_rewards (user_id, reward_type, reward_key, coins_awarded, xp_awarded, streak_day, claim_date)
  VALUES (v_user_id, 'daily_login', 'login', v_coins, v_xp, v_streak, v_today);

  UPDATE public.wallets
  SET free_coins = free_coins + v_coins, updated_at = now()
  WHERE user_id = v_user_id
  RETURNING * INTO v_wallet;

  INSERT INTO public.wallet_transactions (
    user_id, tx_type, coin_type, amount, balance_after, reference_type, reference_id, idempotency_key, description
  ) VALUES (
    v_user_id, 'daily_reward', 'free', v_coins, v_wallet.free_coins + v_wallet.paid_coins,
    'daily_login', v_today::text, 'daily:' || v_user_id::text || ':' || v_today::text,
    format('Day %s Daily Login Reward', v_streak)
  );

  UPDATE public.user_levels
  SET
    xp = xp + v_xp,
    level = GREATEST(1, floor(sqrt((xp + v_xp) / 100.0))::integer + 1),
    updated_at = now()
  WHERE user_id = v_user_id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'streak_day', v_streak,
    'coins_awarded', v_coins,
    'xp_awarded', v_xp,
    'free_coins', v_wallet.free_coins,
    'paid_coins', v_wallet.paid_coins
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. SEED DATA: COIN PACKAGES, VIP TIERS, ORIGINAL VIRTUAL GIFTS
-- -----------------------------------------------------------------------------
INSERT INTO public.coin_packages (name, coins, bonus_coins, price_inr_paise, google_play_product_id, is_popular, sort_order)
VALUES
  ('Starter Pack', 100, 0, 4900, 'wg_coins_100', false, 1),
  ('Gamer Pack', 500, 0, 19900, 'wg_coins_500', true, 2),
  ('Pro Pack', 1200, 0, 39900, 'wg_coins_1200', false, 3),
  ('Elite Pack', 3500, 0, 99900, 'wg_coins_3500', false, 4),
  ('Legend Pack', 8000, 0, 199900, 'wg_coins_8000', false, 5)
ON CONFLICT (google_play_product_id) DO NOTHING;

INSERT INTO public.vip_tiers (level, name, badge_color, frame_style, monthly_price_inr_paise, google_play_product_id, coin_bonus_percent, perks)
VALUES
  (1, 'VIP 1 · Bronze Nova', '#cd7f32', 'ring-amber-600/80', 14900, 'wg_vip_1', 5, '["Bronze Nova profile badge", "Custom chat color", "VIP 1 welcome effect"]'::jsonb),
  (2, 'VIP 2 · Silver Pulse', '#cbd5e1', 'ring-slate-300/80', 29900, 'wg_vip_2', 10, '["Silver Pulse frame", "Unlock VIP gifts", "Priority seat request"]'::jsonb),
  (3, 'VIP 3 · Gold Apex', '#fbbf24', 'ring-amber-400', 59900, 'wg_vip_3', 15, '["Gold Apex animated frame", "Exclusive room themes", "15% bonus free coins on events"]'::jsonb),
  (4, 'VIP 4 · Violet Sovereign', '#a855f7', 'ring-purple-400', 99900, 'wg_vip_4', 20, '["Sovereign animated entrance", "Exclusive luxury gifts", "VIP support channel"]'::jsonb),
  (5, 'VIP 5 · Mythic Crown', '#22d3ee', 'ring-cyan-300', 199900, 'wg_vip_5', 30, '["Mythic Crown aura", "All room decorations unlocked", "Global entrance banner"]'::jsonb)
ON CONFLICT (level) DO NOTHING;

INSERT INTO public.gifts (slug, name, category, icon_key, animation_key, coin_cost, xp_value, min_vip_level, sort_order)
VALUES
  ('crimson_rose', 'Crimson Rose', 'classic', 'rose', 'float_petals', 5, 5, 0, 1),
  ('neon_heart', 'Neon Heart', 'classic', 'heart', 'pulse_hearts', 15, 15, 0, 2),
  ('arcade_star', 'Arcade Star', 'classic', 'star', 'starburst', 30, 30, 0, 3),
  ('crystal_diamond', 'Crystal Diamond', 'luxury', 'diamond', 'prism_flash', 100, 120, 0, 4),
  ('turbo_hypercar', 'Turbo Hypercar', 'animated', 'car', 'speed_drive', 500, 600, 1, 5),
  ('royal_crown', 'Royal Crown', 'vip', 'crown', 'crown_drop', 999, 1250, 2, 6),
  ('galaxy_phoenix', 'Galaxy Phoenix', 'animated', 'flame', 'phoenix_rise', 2500, 3500, 3, 7)
ON CONFLICT (slug) DO NOTHING;
