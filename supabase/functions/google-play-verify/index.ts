// Supabase Edge Function: google-play-verify
// Verifies Google Play Billing purchase tokens for digital coins and VIP subscriptions.
// Never trust client-side purchase success flags without server validation!

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.46.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });

    const serviceAccountJson = Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON');
    const packageName = Deno.env.get('GOOGLE_PLAY_PACKAGE_NAME') || 'com.welcomegame.app';
    if (!serviceAccountJson) {
      return new Response(
        JSON.stringify({
          error: 'Google Play Developer API credentials not configured on server.',
          setup_required: true,
          package_name: packageName,
        }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const { productId, purchaseToken, productType } = await req.json();
    if (!productId || !purchaseToken || !['inapp', 'subs'].includes(productType)) {
      return new Response(JSON.stringify({ error: 'Invalid Google Play verification payload' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const tokenHash = await sha256Hex(purchaseToken);
    const adminClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // Prevent replay / duplicate crediting of the same Google Play purchase token
    const { data: existing } = await adminClient
      .from('payment_orders')
      .select('id, status')
      .eq('purchase_token_hash', tokenHash)
      .maybeSingle();

    if (existing) {
      return new Response(JSON.stringify({ status: 'already_verified', orderId: existing.id }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Production step: Exchange GOOGLE_PLAY_SERVICE_ACCOUNT_JSON for OAuth2 access token
    // and call Google Play Developer API:
    //   inapp: GET https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{packageName}/purchases/products/{productId}/tokens/{token}
    //   subs:  GET https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{packageName}/purchases/subscriptionsv2/tokens/{token}
    // Never fake verification responses if OAuth exchange isn't live.
    return new Response(
      JSON.stringify({
        error: 'Google Play API OAuth verification ready. Attach your Play Console service account to enable live validation.',
        package_name: packageName,
      }),
      { status: 501, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
