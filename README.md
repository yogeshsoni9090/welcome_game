# Welcome_game — Social Gaming & Voice Chat Platform

An original, dark-themed social gaming and 12-seat live voice chat platform built for **Web (Chrome & mobile browsers)** and **Android (Capacitor + Android Studio)**.

> **Important Security Notice:** All real coins, virtual gifts, Daily Rewards, PK battle scores, LiveKit voice tokens, and payment verifications run **strictly on the backend** (Supabase PostgreSQL + RLS + Edge Functions). No API secrets are ever stored in frontend code.

## Tech Stack
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, Lucide Icons
- **Backend:** Supabase (PostgreSQL, Auth, Realtime, Edge Functions)
- **Voice Chat:** LiveKit WebRTC (up to 12 participants per room, server-signed JWT tokens)
- **Web Payments:** Razorpay Checkout (UPI, GPay, PhonePe, Cards, Net Banking) with HMAC signature + webhook verification
- **Android Payments:** Google Play Billing (server-verified purchase tokens & subscriptions)
- **Mobile Shell:** Capacitor 6 + Android Studio (`com.welcomegame.app`)

## Project Structure
```text
welcome_game/
├── public/logo.svg                    # Original Welcome_game brand logo
├── src/
│   ├── components/                    # AppShell, Avatar, BrandLogo, GiftOverlay, BackendBanner
│   ├── contexts/                      # AuthContext, ToastContext
│   ├── lib/                           # supabase, services, utils, validation, constants, unit tests
│   ├── pages/                         # Home, Discover, CreateRoom, VoiceRoom, Messages, Wallet, VIP, PK Battles, Rewards, Leaderboard, Profile, Notifications, Admin, Auth
│   └── types/database.ts              # Shared TypeScript interfaces
├── supabase/
│   ├── migrations/                    # 0001_initial_schema.sql, 0002_rls_policies.sql, 0003_functions_and_seed.sql
│   └── functions/                     # livekit-token, razorpay-create-order, razorpay-verify, razorpay-webhook, google-play-verify, admin-actions
├── capacitor.config.ts
├── .env.example
├── DEPLOYMENT.md
└── ANDROID_BUILD.md
```

## Quick Start (Beginner Friendly)
1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env.local` and fill in your public keys:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_LIVEKIT_URL`
   - `VITE_RAZORPAY_KEY_ID` (for Website only)
3. **Run the database migrations in Supabase:**
   Run the three SQL files inside `supabase/migrations/` in order (`0001`, `0002`, `0003`) in your Supabase SQL Editor, or via `supabase db push`.
4. **Deploy Edge Functions & set server secrets:**
   See [`DEPLOYMENT.md`](./DEPLOYMENT.md).
5. **Run locally:**
   ```bash
   npm run dev
   ```
6. **Verify checks & build:**
   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run build
   ```
