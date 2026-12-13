# Deployment Guide — Welcome_game

## 1. Supabase Backend
1. Create a project at https://supabase.com.
2. Open **SQL Editor** and run in order:
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_rls_policies.sql`
   - `supabase/migrations/0003_functions_and_seed.sql`
   - `supabase/migrations/0004_upgrades_qr_moderation_audit.sql` *(safe non-destructive upgrade)*
   - `supabase/migrations/0005_fix_admin_roles_rls.sql`
   - `supabase/migrations/0006_fix_database_permissions_and_security.sql`
   - `supabase/migrations/0007_fix_livekit_room_security.sql`
   - `supabase/migrations/0008_fix_livekit_realtime_and_seats.sql`
   - `supabase/migrations/0009_fix_speaker_promotion_atomic.sql`
   - `supabase/migrations/0010_fix_service_role_room_lookup_and_grants.sql`
   - `supabase/migrations/0011_fix_password_room_admission.sql`
   - `supabase/migrations/0012_fix_rooms_rls_anon_access.sql`
3. Install the Supabase CLI and log in:
   ```bash
   npm install -g supabase
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```
4. Set all **server-side secrets** (never put these in `.env.local`):
   ```bash
   supabase secrets set LIVEKIT_URL="wss://YOUR_PROJECT.livekit.cloud"
   supabase secrets set LIVEKIT_API_KEY="YOUR_LIVEKIT_API_KEY"
   supabase secrets set LIVEKIT_API_SECRET="YOUR_LIVEKIT_API_SECRET"
   supabase secrets set RAZORPAY_KEY_ID="rzp_test_XXXX"
   supabase secrets set RAZORPAY_KEY_SECRET="YOUR_RAZORPAY_SECRET"
   supabase secrets set RAZORPAY_WEBHOOK_SECRET="YOUR_WEBHOOK_SECRET"
   supabase secrets set GOOGLE_PLAY_PACKAGE_NAME="com.welcomegame.app"
   ```
5. Deploy Edge Functions:
   ```bash
   supabase functions deploy livekit-token
   supabase functions deploy livekit-webhook --no-verify-jwt
   supabase functions deploy razorpay-create-order
   supabase functions deploy razorpay-create-qr
   supabase functions deploy razorpay-qr-status
   supabase functions deploy razorpay-verify
   supabase functions deploy razorpay-webhook --no-verify-jwt
   supabase functions deploy google-play-verify
   supabase functions deploy admin-actions
   ```

6. Enable **Phone OTP SMS Delivery** in Supabase Dashboard:
   - Go to **Authentication → Providers → Phone** and toggle **Enable Phone Provider**.
   - Choose an SMS provider (Twilio, MessageBird, Vonage, or Textlocal) and enter your real Account SID, Auth Token, and verified Sender ID / Phone Number.
   - For Indian (`+91`) SMS delivery, complete DLT template registration with your SMS provider if required by carrier rules.
   - Test with a real mobile number before announcing OTP login as live.

## 2. Grant Your First Admin Account
1. Register your user account in the app.
2. In Supabase SQL Editor, insert your user UUID into `public.admin_roles`:
   ```sql
   INSERT INTO public.admin_roles (user_id, role)
   VALUES ('YOUR_USER_UUID', 'super_admin');
   ```

## 3. Host Website on Vercel or Cloudflare Pages
- **SPA Routing:** Included in [`vercel.json`](./vercel.json) (`/(.*) -> /index.html`).
- **Framework Preset:** `Vite`
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **Vercel Environment Variables (public client values ONLY — never add `SUPABASE_SERVICE_ROLE_KEY`, `LIVEKIT_API_SECRET`, `RAZORPAY_KEY_SECRET`, or `RAZORPAY_WEBHOOK_SECRET` to Vercel):**
  - Required: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
  - Required for live WebRTC voice UI status / connection: `VITE_LIVEKIT_URL`
  - Required for Razorpay Web Checkout: `VITE_RAZORPAY_KEY_ID`
  - Optional metadata: `VITE_APP_NAME`, `VITE_APP_ENV`, `VITE_APP_PLATFORM`

## 4. Razorpay Webhook Setup (Website Only)
- In Razorpay Dashboard → **Webhooks**, add:
  `https://YOUR_PROJECT_REF.supabase.co/functions/v1/razorpay-webhook`
- Subscribe to `qr_code.credited`, `qr_code.closed`, `payment.captured`, `payment.failed`, and `refund.processed`.
- Enable the **QR Codes API** inside your Razorpay Dashboard (**Settings → API Keys / Features**) to generate dynamic UPI QR codes.
- Use the exact same secret in `RAZORPAY_WEBHOOK_SECRET`.
