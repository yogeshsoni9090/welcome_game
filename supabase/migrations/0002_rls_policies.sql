-- =============================================================================
-- Welcome_game: 0002_rls_policies.sql
-- Strict Row Level Security (RLS) policies on all public tables
-- =============================================================================

-- Helper function: checks if current authenticated user is an admin
CREATE OR REPLACE FUNCTION public.is_admin(check_user uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_roles WHERE user_id = check_user
  );
$$;

-- Enable RLS on EVERY table
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pk_battles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coin_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vip_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vip_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;

-- PROFILES: public read of non-sensitive profile card data; self update only
CREATE POLICY profiles_select_all ON public.profiles FOR SELECT USING (true);
CREATE POLICY profiles_insert_self ON public.profiles FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND is_banned = (SELECT is_banned FROM public.profiles WHERE id = auth.uid())
    AND vip_level = (SELECT vip_level FROM public.profiles WHERE id = auth.uid())
  );
CREATE POLICY profiles_admin_all ON public.profiles FOR ALL USING (public.is_admin());

-- ADMIN ROLES: only admins can view/manage
CREATE POLICY admin_roles_select ON public.admin_roles FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY admin_roles_manage ON public.admin_roles FOR ALL USING (
  EXISTS (SELECT 1 FROM public.admin_roles WHERE user_id = auth.uid() AND role = 'super_admin')
);

-- USER LEVELS: readable for leaderboards, never directly editable by clients
CREATE POLICY user_levels_select ON public.user_levels FOR SELECT USING (true);

-- WALLETS & LEDGER: strictly owner read only; ZERO client insert/update/delete
CREATE POLICY wallets_select_own ON public.wallets FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY wallet_tx_select_own ON public.wallet_transactions FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- ROOMS: public/password visible to all, private visible to host/participants/admins
CREATE POLICY rooms_select ON public.rooms FOR SELECT USING (
  visibility IN ('public', 'password')
  OR host_id = auth.uid()
  OR public.is_admin()
  OR EXISTS (
    SELECT 1 FROM public.room_participants rp
    WHERE rp.room_id = id AND rp.user_id = auth.uid() AND rp.left_at IS NULL
  )
);
CREATE POLICY rooms_insert_host ON public.rooms FOR INSERT WITH CHECK (auth.uid() = host_id);
CREATE POLICY rooms_update_host ON public.rooms FOR UPDATE USING (auth.uid() = host_id OR public.is_admin());
CREATE POLICY rooms_delete_admin ON public.rooms FOR DELETE USING (auth.uid() = host_id OR public.is_admin());

-- ROOM PARTICIPANTS
CREATE POLICY room_participants_select ON public.room_participants FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY room_participants_insert ON public.room_participants FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY room_participants_update ON public.room_participants FOR UPDATE USING (
  auth.uid() = user_id
  OR public.is_admin()
  OR EXISTS (
    SELECT 1 FROM public.rooms r WHERE r.id = room_id AND r.host_id = auth.uid()
  )
);

-- ROOM MESSAGES
CREATE POLICY room_messages_select ON public.room_messages FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY room_messages_insert ON public.room_messages FOR INSERT WITH CHECK (auth.uid() = sender_id);

-- FRIENDSHIPS
CREATE POLICY friendships_select ON public.friendships FOR SELECT USING (auth.uid() = user_id OR auth.uid() = friend_id);
CREATE POLICY friendships_insert ON public.friendships FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY friendships_update ON public.friendships FOR UPDATE USING (auth.uid() = user_id OR auth.uid() = friend_id);
CREATE POLICY friendships_delete ON public.friendships FOR DELETE USING (auth.uid() = user_id OR auth.uid() = friend_id);

-- FOLLOWS
CREATE POLICY follows_select ON public.follows FOR SELECT USING (true);
CREATE POLICY follows_insert ON public.follows FOR INSERT WITH CHECK (auth.uid() = follower_id);
CREATE POLICY follows_delete ON public.follows FOR DELETE USING (auth.uid() = follower_id);

-- USER BLOCKS
CREATE POLICY blocks_select ON public.user_blocks FOR SELECT USING (auth.uid() = blocker_id);
CREATE POLICY blocks_insert ON public.user_blocks FOR INSERT WITH CHECK (auth.uid() = blocker_id);
CREATE POLICY blocks_delete ON public.user_blocks FOR DELETE USING (auth.uid() = blocker_id);

-- PRIVATE MESSAGES: strictly sender or receiver only
CREATE POLICY messages_select ON public.messages FOR SELECT USING (auth.uid() = sender_id OR auth.uid() = receiver_id);
CREATE POLICY messages_insert ON public.messages FOR INSERT WITH CHECK (
  auth.uid() = sender_id
  AND NOT EXISTS (
    SELECT 1 FROM public.user_blocks ub
    WHERE (ub.blocker_id = receiver_id AND ub.blocked_id = auth.uid())
       OR (ub.blocker_id = auth.uid() AND ub.blocked_id = receiver_id)
  )
);
CREATE POLICY messages_update_read ON public.messages FOR UPDATE USING (auth.uid() = receiver_id);

-- GIFTS CATALOGUE: public read, admin write
CREATE POLICY gifts_select ON public.gifts FOR SELECT USING (is_active = true OR public.is_admin());
CREATE POLICY gifts_admin ON public.gifts FOR ALL USING (public.is_admin());

-- GIFT TRANSACTIONS: sender, receiver, or admin (never client-inserted directly)
CREATE POLICY gift_tx_select ON public.gift_transactions FOR SELECT USING (
  auth.uid() = sender_id OR auth.uid() = receiver_id OR public.is_admin()
);

-- PK BATTLES: readable by authenticated users
CREATE POLICY pk_battles_select ON public.pk_battles FOR SELECT USING (true);
CREATE POLICY pk_battles_insert ON public.pk_battles FOR INSERT WITH CHECK (auth.uid() = host_a_id);
CREATE POLICY pk_battles_update ON public.pk_battles FOR UPDATE USING (
  auth.uid() = host_a_id OR auth.uid() = host_b_id OR public.is_admin()
);

-- COIN PACKAGES & VIP TIERS: public read, admin write
CREATE POLICY coin_packages_select ON public.coin_packages FOR SELECT USING (is_active = true OR public.is_admin());
CREATE POLICY coin_packages_admin ON public.coin_packages FOR ALL USING (public.is_admin());
CREATE POLICY vip_tiers_select ON public.vip_tiers FOR SELECT USING (is_active = true OR public.is_admin());
CREATE POLICY vip_tiers_admin ON public.vip_tiers FOR ALL USING (public.is_admin());

-- PAYMENT ORDERS & EVENTS: strictly owner read / admin read; ZERO client writes
CREATE POLICY payment_orders_select ON public.payment_orders FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY payment_events_admin ON public.payment_events FOR SELECT USING (public.is_admin());

-- VIP MEMBERSHIPS
CREATE POLICY vip_memberships_select ON public.vip_memberships FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- REWARDS: owner read only
CREATE POLICY user_rewards_select ON public.user_rewards FOR SELECT USING (auth.uid() = user_id OR public.is_admin());

-- NOTIFICATIONS: owner read & mark-read
CREATE POLICY notifications_select ON public.notifications FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY notifications_update ON public.notifications FOR UPDATE USING (auth.uid() = user_id);

-- REPORTS: reporter can create & view own; admins view/resolve all
CREATE POLICY reports_insert ON public.reports FOR INSERT WITH CHECK (auth.uid() = reporter_id);
CREATE POLICY reports_select ON public.reports FOR SELECT USING (auth.uid() = reporter_id OR public.is_admin());
CREATE POLICY reports_admin_update ON public.reports FOR UPDATE USING (public.is_admin());
