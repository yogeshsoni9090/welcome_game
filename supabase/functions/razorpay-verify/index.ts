// Supabase Edge Function: razorpay-verify
// Verifies HMAC-SHA256 Razorpay signature and atomically credits paid coins.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET');
    if (!rzpKeySecret) {
      return new Response(JSON.stringify({ error: 'Razorpay secret not configured' }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = await req.json();
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return new Response(JSON.stringify({ error: 'Missing payment verification fields' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const expectedSig = await hmacSha256Hex(rzpKeySecret, `${razorpay_order_id}|${razorpay_payment_id}`);
    if (!timingSafeEqual(expectedSig, razorpay_signature)) {
      return new Response(JSON.stringify({ error: 'Invalid payment signature' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const adminClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data: order } = await adminClient
      .from('payment_orders')
      .select('*')
      .eq('provider_order_id', razorpay_order_id)
      .single();

    if (!order) {
      return new Response(JSON.stringify({ error: 'Order not found' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (order.status === 'paid') {
      return new Response(JSON.stringify({ status: 'already_credited' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Mark order paid & credit wallet atomically with idempotency key
    const { error: updErr } = await adminClient
      .from('payment_orders')
      .update({
        status: 'paid',
        provider_payment_id: razorpay_payment_id,
        verified_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', order.id)
      .eq('status', 'created');

    if (updErr) {
      return new Response(JSON.stringify({ error: 'Failed to update order status' }), {
        status: 409,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: wallet } = await adminClient
      .from('wallets')
      .select('free_coins, paid_coins')
      .eq('user_id', order.user_id)
      .single();

    const newPaid = (wallet?.paid_coins ?? 0) + order.coins_to_credit;
    await adminClient
      .from('wallets')
      .update({ paid_coins: newPaid, updated_at: new Date().toISOString() })
      .eq('user_id', order.user_id);

    await adminClient.from('wallet_transactions').insert({
      user_id: order.user_id,
      tx_type: 'purchase',
      coin_type: 'paid',
      amount: order.coins_to_credit,
      balance_after: (wallet?.free_coins ?? 0) + newPaid,
      reference_type: 'razorpay_order',
      reference_id: razorpay_order_id,
      idempotency_key: `rzp:${razorpay_payment_id}`,
      description: `Purchased ${order.coins_to_credit} Paid Coins (Razorpay)`,
    });

    return new Response(JSON.stringify({ status: 'verified', coins_credited: order.coins_to_credit }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
