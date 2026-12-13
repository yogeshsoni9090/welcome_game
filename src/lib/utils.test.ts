import { describe, it, expect } from 'vitest';
import {
  formatCoins,
  formatInrFromPaise,
  isValidPhoneE164,
  levelFromXp,
  normalizeIndianPhone,
  sanitizeText,
} from './utils';

describe('Welcome_game utils', () => {
  it('formats coin values cleanly', () => {
    expect(formatCoins(0)).toBe('0');
    expect(formatCoins(500)).toBe('500');
    expect(formatCoins(1200)).toBe('1.2K');
    expect(formatCoins(8000)).toBe('8K');
    expect(formatCoins(1500000)).toBe('1.5M');
  });

  it('formats INR prices from paise accurately', () => {
    expect(formatInrFromPaise(4900)).toBe('₹49');
    expect(formatInrFromPaise(19900)).toBe('₹199');
    expect(formatInrFromPaise(199900)).toBe('₹1,999');
  });

  it('computes player level monotonically from XP', () => {
    expect(levelFromXp(0)).toBe(1);
    expect(levelFromXp(100)).toBe(2);
    expect(levelFromXp(400)).toBe(3);
    expect(levelFromXp(-50)).toBe(1);
  });

  it('strips angle brackets from untrusted text', () => {
    expect(sanitizeText('  <script>hello</script>  ')).toBe('scripthello/script');
  });

  it('normalizes and validates Indian mobile numbers for OTP', () => {
    expect(normalizeIndianPhone('9876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('919876543210')).toBe('+919876543210');
    expect(normalizeIndianPhone('+91 98765 43210')).toBe('+919876543210');
    expect(isValidPhoneE164('+919876543210')).toBe(true);
    expect(isValidPhoneE164('98765')).toBe(false);
  });
});
