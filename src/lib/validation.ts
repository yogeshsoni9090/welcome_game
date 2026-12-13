import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export const registerSchema = z.object({
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .max(24, 'Username must be 24 characters or fewer')
    .regex(/^[a-zA-Z0-9_]+$/, 'Only letters, numbers, and underscores are allowed'),
  displayName: z.string().min(2, 'Display name is required').max(40),
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

export const createRoomSchema = z.object({
  title: z.string().min(3, 'Room title must be at least 3 characters').max(80),
  description: z.string().max(400).default(''),
  announcement: z.string().max(300).default('Welcome! Be respectful and enjoy the voice chat.'),
  category: z.enum(['social', 'gaming', 'music', 'chill', 'pk_battle', 'trivia']),
  visibility: z.enum(['public', 'private', 'password']),
  password: z.string().optional(),
  maxParticipants: z.number().int().min(2).max(12).default(12),
  theme: z.enum(['violet', 'cyan', 'gold', 'rose', 'emerald']).default('violet'),
});

export const reportSchema = z.object({
  reason: z.string().min(3, 'Select or enter a reason').max(120),
  details: z.string().max(1000).default(''),
});
