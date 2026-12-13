# Android Build Guide — Welcome_game

## Prerequisites
- Android Studio (latest stable)
- JDK 17+
- Android SDK Platform 34+

## Steps to Build the Android App
1. Build the production web bundle:
   ```bash
   npm run build
   ```
2. Generate the Capacitor Android project (first time only):
   ```bash
   npx cap add android
   ```
3. Sync web assets into Android:
   ```bash
   npx cap sync android
   ```
4. Open in Android Studio:
   ```bash
   npx cap open android
   ```
5. In `android/app/src/main/AndroidManifest.xml`, ensure microphone & internet permissions are present:
   ```xml
   <uses-permission android:name="android.permission.INTERNET" />
   <uses-permission android:name="android.permission.RECORD_AUDIO" />
   <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
   <uses-permission android:name="com.android.vending.BILLING" />
   ```
6. **Google Play Billing Compliance:**
   - Inside the Android Google Play build, **Razorpay is automatically disabled** by `isAndroidPlayApp()` and blocked server-side by the `razorpay-create-order` Edge Function.
   - Configure the following in-app product IDs in Google Play Console:
     - Coins: `wg_coins_100`, `wg_coins_500`, `wg_coins_1200`, `wg_coins_3500`, `wg_coins_8000`
     - VIP Subscriptions: `wg_vip_1`, `wg_vip_2`, `wg_vip_3`, `wg_vip_4`, `wg_vip_5`
   - Connect your Google Play service account JSON to `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` in Supabase secrets.
7. Build a signed AAB in Android Studio (**Build → Generate Signed Bundle / APK**) and upload to Google Play Console.
