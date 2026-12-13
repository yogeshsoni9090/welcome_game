import { supabase, isSupabaseConfigured } from './supabase';
import { isAndroidPlayApp } from './utils';
import type { CoinPackage } from '@/types/database';

export interface LiveKitJoinResult {
  token: string;
  url: string;
  roomName: string;
  role: 'host' | 'co_host' | 'speaker' | 'listener';
  canPublish?: boolean;
  isMuted?: boolean;
  isModMuted?: boolean;
  isGloballyMuted?: boolean;
  maxParticipants?: number;
}

export async function requestLiveKitToken(roomId: string, password?: string): Promise<LiveKitJoinResult> {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured. Connect your Supabase project in .env.local to enable live LiveKit voice tokens.');
  }

  const { data, error } = await supabase.functions.invoke('livekit-token', {
    body: { roomId, password: password ?? null },
  });

  if (error || !data?.token || !data?.url) {
    let serverMsg = data?.error || error?.message || 'Could not obtain LiveKit access token from server.';
    // Extract JSON body from FunctionsHttpError when available
    if (error && 'context' in error && error.context && typeof (error.context as Response).json === 'function') {
      try {
        const body = await (error.context as Response).json();
        if (body?.error) serverMsg = body.error;
      } catch {
        // Keep fallback message
      }
    }
    throw new Error(serverMsg);
  }

  return data as LiveKitJoinResult;
}

export interface RazorpayOrderResult {
  orderId: string;
  amount: number;
  currency: string;
  keyId: string;
  packageName: string;
  coins: number;
}

export async function createWebRazorpayOrder(pkg: CoinPackage): Promise<RazorpayOrderResult> {
  if (isAndroidPlayApp()) {
    throw new Error('Razorpay is not allowed in the Google Play Android build. Use Google Play Billing.');
  }
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured. Connect backend credentials before initiating real Razorpay payments.');
  }

  const { data, error } = await supabase.functions.invoke('razorpay-create-order', {
    body: { packageId: pkg.id, platform: 'web' },
  });

  if (error || !data?.orderId) {
    throw new Error(error?.message || data?.error || 'Failed to create Razorpay order on server.');
  }
  return data as RazorpayOrderResult;
}

export async function verifyWebRazorpayPayment(payload: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}): Promise<{ status: string; coins_credited?: number }> {
  const { data, error } = await supabase.functions.invoke('razorpay-verify', {
    body: payload,
  });
  if (error) throw new Error(error.message || 'Payment verification failed.');
  return data;
}

export async function verifyAndroidPlayPurchase(payload: {
  productId: string;
  purchaseToken: string;
  productType: 'inapp' | 'subs';
}) {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase backend is required to verify Google Play purchases.');
  }
  const { data, error } = await supabase.functions.invoke('google-play-verify', {
    body: payload,
  });
  if (error) throw new Error(error.message || 'Google Play verification failed.');
  return data;
}

export interface RazorpayQrOrderResult {
  orderId: string;
  qrCodeId: string;
  qrImageUrl: string;
  expiresAt: string;
  amountPaise: number;
  coins: number;
  packageName: string;
}

export async function createWebRazorpayQr(pkg: CoinPackage): Promise<RazorpayQrOrderResult> {
  if (isAndroidPlayApp()) {
    throw new Error('UPI QR payments are disabled in the Google Play Android build. Use Google Play Billing.');
  }
  if (!isSupabaseConfigured) {
    throw new Error('Supabase backend is not configured. Connect Supabase and Razorpay credentials to generate real UPI QR codes.');
  }
  const { data, error } = await supabase.functions.invoke('razorpay-create-qr', {
    body: { packageId: pkg.id, platform: 'web' },
  });
  if (error || !data?.qrCodeId || !data?.qrImageUrl) {
    throw new Error(error?.message || data?.error || 'Could not generate dynamic UPI QR code from server.');
  }
  return data as RazorpayQrOrderResult;
}

export interface RazorpayQrStatusResult {
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'refunded';
  coinsCredited?: number;
  transactionId?: string | null;
}

export async function checkRazorpayQrStatus(orderId: string): Promise<RazorpayQrStatusResult> {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase backend is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('razorpay-qr-status', {
    body: { orderId },
  });
  if (error) throw new Error(error.message || 'Could not refresh payment status.');
  return data as RazorpayQrStatusResult;
}
