// Supabase Edge Function: razorpay-webhook
// Verifies X-Razorpay-Signature (timing-safe), deduplicates events,
// credits UPI QR & Checkout payments atomically, and tracks refunds/failures.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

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
  const webhookSecret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET');
  if (!webhookSecret) return new Response('Webhook secret missing', { status: 503 });

  const signature = req.headers.get('X-Razorpay-Signature') || '';
  const rawBody = await req.text();
  const expected = await hmacSha256Hex(webhookSecret, rawBody);

  if (!timingSafeEqual(signature, expected)) {
    return new Response('Invalid webhook signature', { status: 400 });
  }

  const event = JSON.parse(rawBody);
  const paymentEntity = event.payload?.payment?.entity;
  const qrEntity = event.payload?.qr_code?.entity;
  const refundEntity = event.payload?.refund?.entity;

  const eventId = `${event.event}:${paymentEntity?.id || qrEntity?.id || refundEntity?.id || event.created_at}`;

  const adminClient = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  // Deduplicate webhook events strictly via UNIQUE(event_id)
  const { error: dupErr } = await adminClient.from('payment_events').insert({
    provider: 'razorpay',
    event_id: eventId,
    event_type: event.event,
    payload: event,
  });

  if (dupErr) {
    return new Response(JSON.stringify({ status: 'duplicate_ignored' }), { status: 200 });
  }

  // Handle UPI QR credited or standard Checkout payment captured
  if (event.event === 'qr_code.credited' && qrEntity?.id && paymentEntity?.id) {
    const { data: order } = await adminClient
      .from('payment_orders')
      .select('id, amount_paise, coins_to_credit')
      .eq('qr_code_id', qrEntity.id)
      .maybeSingle();

    if (order && paymentEntity.amount === order.amount_paise) {
      await adminClient.rpc('credit_verified_payment_order', {
        p_order_id: order.id,
        p_provider_payment_id: paymentEntity.id,
        p_description: `Purchased ${order.coins_to_credit} Paid Coins (UPI QR Webhook)`,
      });
    }
  } else if (event.event === 'payment.captured' && paymentEntity?.order_id) {
    const { data: order } = await adminClient
      .from('payment_orders')
      .select('id, amount_paise, coins_to_credit')
      .eq('provider_order_id', paymentEntity.order_id)
      .maybeSingle();

    if (order && paymentEntity.amount === order.amount_paise) {
      await adminClient.rpc('credit_verified_payment_order', {
        p_order_id: order.id,
        p_provider_payment_id: paymentEntity.id,
        p_description: `Purchased ${order.coins_to_credit} Paid Coins (Razorpay Webhook)`,
      });
    }
  } else if (event.event === 'qr_code.closed' && qrEntity?.id) {
    await adminClient
      .from('payment_orders')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('qr_code_id', qrEntity.id)
      .eq('status', 'created');
  } else if (event.event === 'payment.failed' && paymentEntity?.order_id) {
    await adminClient
      .from('payment_orders')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('provider_order_id', paymentEntity.order_id)
      .eq('status', 'created');
  } else if (event.event === 'refund.processed' && refundEntity?.payment_id) {
    await adminClient
      .from('payment_orders')
      .update({ status: 'refunded', refund_status: 'refunded', updated_at: new Date().toISOString() })
      .eq('provider_payment_id', refundEntity.payment_id);
  }

  return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
});
