// Supabase Edge Function: razorpay-qr-status
// Safely polls Razorpay QR payments server-side and atomically credits coins ONLY after verified capture.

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
    if (!authHeader) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });

    const rzpKeyId = Deno.env.get('RAZORPAY_KEY_ID');
    const rzpKeySecret = Deno.env.get('RAZORPAY_KEY_SECRET');
    if (!rzpKeyId || !rzpKeySecret) {
      return new Response(JSON.stringify({ error: 'Razorpay credentials missing on server.' }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    });
    const adminClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });

    const { orderId } = await req.json();
    const { data: order } = await adminClient
      .from('payment_orders')
      .select('*')
      .eq('id', orderId)
      .eq('user_id', user.id)
      .single();

    if (!order) {
      return new Response(JSON.stringify({ error: 'Payment order not found.' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (order.status === 'paid') {
      return new Response(
        JSON.stringify({
          status: 'paid',
          coinsCredited: order.coins_to_credit,
          transactionId: order.provider_payment_id || order.provider_order_id,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    if (order.status === 'refunded') {
      return new Response(JSON.stringify({ status: 'refunded', transactionId: order.provider_payment_id }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Query Razorpay official QR payments endpoint
    const basicAuth = btoa(`${rzpKeyId}:${rzpKeySecret}`);
    const payRes = await fetch(`https://api.razorpay.com/v1/payments/qr_codes/${order.qr_code_id}/payments`, {
      headers: { Authorization: `Basic ${basicAuth}` },
    });

    if (!payRes.ok) {
      return new Response(JSON.stringify({ status: 'pending' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const payData = await payRes.json();
    const captured = (payData.items || []).find(
      (p: { status: string; amount: number }) => p.status === 'captured' && p.amount === order.amount_paise,
    );

    if (captured) {
      await adminClient.rpc('credit_verified_payment_order', {
        p_order_id: order.id,
        p_provider_payment_id: captured.id,
        p_description: `Purchased ${order.coins_to_credit} Paid Coins (UPI QR)`,
      });
      return new Response(
        JSON.stringify({
          status: 'paid',
          coinsCredited: order.coins_to_credit,
          transactionId: captured.id,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const failed = (payData.items || []).some((p: { status: string }) => p.status === 'failed');
    if (failed) {
      await adminClient
        .from('payment_orders')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('id', order.id)
        .eq('status', 'created');
      return new Response(JSON.stringify({ status: 'failed' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (order.qr_expires_at && new Date(order.qr_expires_at).getTime() < Date.now()) {
      await adminClient
        .from('payment_orders')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('id', order.id)
        .eq('status', 'created');
      return new Response(JSON.stringify({ status: 'expired' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ status: 'pending' }), {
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
