// Supabase Edge Function: razorpay-create-qr
// Creates a dynamic, single-use Razorpay UPI QR code tied to a unique internal payment_order.
// WEBSITE ONLY — Strictly blocked for Google Play Android builds.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID');
    const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET');
    if (!rzpKeyId || !rzpKeySecret) {
      return new Response(
        JSON.stringify({ error: 'Razorpay API credentials are not configured on the server.' }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    });
    const adminClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: { user } } = await userClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { packageId, platform } = await req.json();
    if (platform === 'android_play') {
      return new Response(
        JSON.stringify({
          error: 'UPI QR payments are disabled in the Google Play Android app. Use Google Play Billing.',
        }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const { data: profile } = await adminClient
      .from('profiles')
      .select('is_banned, suspended_until, display_name')
      .eq('id', user.id)
      .single();

    if (!profile || profile.is_banned) {
      return new Response(JSON.stringify({ error: 'Account is banned or unavailable.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: pkg, error: pkgErr } = await adminClient
      .from('coin_packages')
      .select('*')
      .eq('id', packageId)
      .eq('is_active', true)
      .single();

    if (pkgErr || !pkg) {
      return new Response(JSON.stringify({ error: 'Coin package not found or inactive.' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const totalCoins = pkg.coins + (pkg.bonus_coins || 0);
    const closeBy = Math.floor(Date.now() / 1000) + 15 * 60; // 15-minute expiry for single-use QR

    // Official Razorpay QR Code API
    const basicAuth = btoa(`${rzpKeyId}:${rzpKeySecret}`);
    const qrRes = await fetch('https://api.razorpay.com/v1/payments/qr_codes', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'upi_qr',
        name: `Welcome_game ${pkg.name}`,
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: pkg.price_inr_paise,
        description: `${totalCoins} Paid Coins for Welcome_game`,
        close_by: closeBy,
        notes: {
          user_id: user.id,
          package_id: pkg.id,
          coins: String(totalCoins),
        },
      }),
    });

    if (!qrRes.ok) {
      const detail = await qrRes.text();
      return new Response(
        JSON.stringify({ error: 'Razorpay UPI QR creation failed. Check that QR Codes API is enabled on your Razorpay account.', detail }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const qrData = await qrRes.json();
    const expiresAtIso = new Date((qrData.close_by || closeBy) * 1000).toISOString();

    const { data: orderRow, error: insErr } = await adminClient
      .from('payment_orders')
      .insert({
        user_id: user.id,
        package_id: pkg.id,
        provider: 'razorpay',
        payment_method: 'upi_qr',
        provider_order_id: qrData.id,
        qr_code_id: qrData.id,
        qr_image_url: qrData.image_url,
        qr_expires_at: expiresAtIso,
        status: 'created',
        refund_status: 'none',
        amount_paise: pkg.price_inr_paise,
        currency: 'INR',
        coins_to_credit: totalCoins,
        metadata: { package_name: pkg.name, display_name: profile.display_name },
      })
      .select('id')
      .single();

    if (insErr || !orderRow) {
      return new Response(JSON.stringify({ error: 'Could not save payment order.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(
      JSON.stringify({
        orderId: orderRow.id,
        qrCodeId: qrData.id,
        qrImageUrl: qrData.image_url,
        expiresAt: expiresAtIso,
        amountPaise: pkg.price_inr_paise,
        coins: totalCoins,
        packageName: pkg.name,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
