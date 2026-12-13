-- =============================================================================
-- Welcome_game: 0004_upgrades_qr_moderation_audit.sql
-- Non-destructive upgrade: UPI QR payments, room bans, admin audit logs,
-- moderation states (suspend / global mute), and atomic payment crediting.
-- Safe to run on top of existing data without deleting any rows.
-- =============================================================================

-- 1. PROFILES: phone, suspension, global mute, private admin notes
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS suspended_until timestamptz,
  ADD COLUMN IF NOT EXISTS global_muted_until timestamptz,
  ADD COLUMN IF NOT EXISTS admin_notes text DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_profiles_phone ON public.profiles(phone) WHERE phone IS NOT NULL;

-- 2. PAYMENT ORDERS: UPI QR fields + payment method + refund status
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'razorpay_checkout',
  ADD COLUMN IF NOT EXISTS qr_code_id text,
  ADD COLUMN IF NOT EXISTS qr_image_url text,
  ADD COLUMN IF NOT EXISTS qr_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none'
    CHECK (refund_status IN ('none', 'requested', 'refunded'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_qr_code_id
  ON public.payment_orders(qr_code_id)
  WHERE qr_code_id IS NOT NULL;

-- 3. REPORTS: standardized moderation category
ALTER TABLE public.reports
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other'
    CHECK (category IN (
      'abusive_language',
      'harassment',
      'threats',
      'spam',
      'inappropriate_behaviour',
      'fake_account',
      'other'
    ));

-- 4. ROOM BANS: block specific users from rejoining a specific room
CREATE TABLE IF NOT EXISTS public.room_bans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  banned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT 'Removed by host/moderator',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(room_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_room_bans_room_user ON public.room_bans(room_id, user_id);

-- 5. ADMIN AUDIT LOGS: immutable history of all administrative/moderation actions
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  action text NOT NULL,
  reason text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON public.admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target ON public.admin_audit_logs(target_user_id, created_at DESC);

-- Enable RLS on new tables
ALTER TABLE public.room_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS room_bans_select ON public.room_bans;
CREATE POLICY room_bans_select ON public.room_bans FOR SELECT USING (
  auth.uid() = user_id
  OR public.is_admin()
  OR EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid())
);

DROP POLICY IF EXISTS room_bans_manage ON public.room_bans;
CREATE POLICY room_bans_manage ON public.room_bans FOR ALL USING (
  public.is_admin()
  OR EXISTS (SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid())
);

DROP POLICY IF EXISTS admin_audit_logs_select ON public.admin_audit_logs;
CREATE POLICY admin_audit_logs_select ON public.admin_audit_logs FOR SELECT USING (public.is_admin());

-- Prevent clients from editing phone-less/suspended/global_muted fields on their own profile
DROP POLICY IF EXISTS profiles_update_self ON public.profiles;
CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND is_banned = (SELECT is_banned FROM public.profiles WHERE id = auth.uid())
    AND vip_level = (SELECT vip_level FROM public.profiles WHERE id = auth.uid())
    AND suspended_until IS NOT DISTINCT FROM (SELECT suspended_until FROM public.profiles WHERE id = auth.uid())
    AND global_muted_until IS NOT DISTINCT FROM (SELECT global_muted_until FROM public.profiles WHERE id = auth.uid())
  );

-- 6. ATOMIC IDEMPOTENT PAYMENT CREDITING FUNCTION (called only by server/service_role)
CREATE OR REPLACE FUNCTION public.credit_verified_payment_order(
  p_order_id uuid,
  p_provider_payment_id text,
  p_description text DEFAULT 'Verified Coin Purchase'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_wallet public.wallets%ROWTYPE;
  v_idem_key text;
BEGIN
  SELECT * INTO v_order FROM public.payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF v_order.status = 'paid' THEN
    RETURN jsonb_build_object(
      'status', 'already_credited',
      'coins_credited', v_order.coins_to_credit,
      'order_id', v_order.id
    );
  END IF;

  v_idem_key := v_order.provider || ':' || COALESCE(p_provider_payment_id, v_order.provider_order_id);

  IF EXISTS (SELECT 1 FROM public.wallet_transactions WHERE idempotency_key = v_idem_key) THEN
    UPDATE public.payment_orders
    SET status = 'paid',
        provider_payment_id = COALESCE(provider_payment_id, p_provider_payment_id),
        verified_at = COALESCE(verified_at, now()),
        updated_at = now()
    WHERE id = v_order.id;

    RETURN jsonb_build_object('status', 'already_credited', 'coins_credited', v_order.coins_to_credit);
  END IF;

  UPDATE public.payment_orders
  SET status = 'paid',
      provider_payment_id = COALESCE(p_provider_payment_id, provider_payment_id),
      verified_at = now(),
      updated_at = now()
  WHERE id = v_order.id;

  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = v_order.user_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.wallets (user_id, free_coins, paid_coins)
    VALUES (v_order.user_id, 0, v_order.coins_to_credit)
    RETURNING * INTO v_wallet;
  ELSE
    UPDATE public.wallets
    SET paid_coins = paid_coins + v_order.coins_to_credit,
        updated_at = now()
    WHERE user_id = v_order.user_id
    RETURNING * INTO v_wallet;
  END IF;

  INSERT INTO public.wallet_transactions (
    user_id, tx_type, coin_type, amount, balance_after,
    reference_type, reference_id, idempotency_key, description
  ) VALUES (
    v_order.user_id,
    'purchase',
    'paid',
    v_order.coins_to_credit,
    v_wallet.free_coins + v_wallet.paid_coins,
    v_order.payment_method,
    COALESCE(p_provider_payment_id, v_order.provider_order_id),
    v_idem_key,
    p_description
  );

  INSERT INTO public.notifications (user_id, type, title, body, data)
  VALUES (
    v_order.user_id,
    'system',
    'Coins Credited!',
    format('%s Paid Coins have been added to your wallet.', v_order.coins_to_credit),
    jsonb_build_object('order_id', v_order.id, 'coins', v_order.coins_to_credit)
  );

  RETURN jsonb_build_object(
    'status', 'credited',
    'coins_credited', v_order.coins_to_credit,
    'free_coins', v_wallet.free_coins,
    'paid_coins', v_wallet.paid_coins
  );
END;
$$;

-- Restrict direct execution of payment crediting to service_role only
REVOKE ALL ON FUNCTION public.credit_verified_payment_order(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_verified_payment_order(uuid, text, text) TO service_role;
