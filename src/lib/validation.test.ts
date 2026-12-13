import { describe, it, expect } from 'vitest';
import { createRoomSchema, registerSchema, loginSchema } from './validation';

describe('Welcome_game validation schemas', () => {
  it('accepts valid registration data', () => {
    const res = registerSchema.safeParse({
      username: 'player_one',
      displayName: 'Player One',
      email: 'player@example.com',
      password: 'StrongPassword123',
    });
    expect(res.success).toBe(true);
  });

  it('rejects invalid usernames with spaces or symbols', () => {
    const res = registerSchema.safeParse({
      username: 'bad user!',
      displayName: 'Bad',
      email: 'player@example.com',
      password: 'StrongPassword123',
    });
    expect(res.success).toBe(false);
  });

  it('enforces max 12 participants per voice room', () => {
    const tooMany = createRoomSchema.safeParse({
      title: 'Squad Room',
      category: 'gaming',
      visibility: 'public',
      maxParticipants: 15,
    });
    expect(tooMany.success).toBe(false);

    const valid = createRoomSchema.safeParse({
      title: 'Squad Room',
      category: 'gaming',
      visibility: 'public',
      maxParticipants: 12,
    });
    expect(valid.success).toBe(true);
  });

  it('validates login email and password', () => {
    expect(loginSchema.safeParse({ email: 'not-an-email', password: '123' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'user@example.com', password: 'password123' }).success).toBe(true);
  });
});
