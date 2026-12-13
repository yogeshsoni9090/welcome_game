import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  user: null as { id: string; email?: string } | null,
  profile: null as { display_name: string; vip_level: number } | null,
  loading: false,
  roomsData: [] as Array<Record<string, unknown>>,
  fromCalls: [] as string[],
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockState.user,
    profile: mockState.profile,
    wallet: null,
    userLevel: 1,
    userXp: 0,
    isAdmin: false,
    adminRole: null,
    adminError: null,
    loading: mockState.loading,
    isConfigured: true,
    signInWithEmail: vi.fn(),
    signUpWithEmail: vi.fn(),
    signInWithPhoneOtp: vi.fn(),
    verifyPhoneOtp: vi.fn(),
    resetPassword: vi.fn(),
    signOut: vi.fn(),
    refreshProfile: vi.fn(),
    refreshWallet: vi.fn(),
  }),
}));

vi.mock('@/lib/supabase', () => {
  const createChain = (table: string) => {
    const chain: {
      select: () => typeof chain;
      eq: () => typeof chain;
      neq: () => typeof chain;
      order: () => typeof chain;
      limit: () => Promise<{ data: unknown[]; error: null }>;
      then: (
        onFulfilled: (val: { data: unknown[]; error: null }) => unknown,
        onRejected?: (err: unknown) => unknown,
      ) => Promise<unknown>;
    } = {
      select: () => chain,
      eq: () => chain,
      neq: () => chain,
      order: () => chain,
      limit: () => Promise.resolve({ data: table === 'rooms' ? mockState.roomsData : [], error: null }),
      then: (onFulfilled, onRejected) =>
        Promise.resolve({ data: table === 'rooms' ? mockState.roomsData : [], error: null }).then(
          onFulfilled,
          onRejected,
        ),
    };
    return chain;
  };

  return {
    isSupabaseConfigured: true,
    supabase: {
      from: (table: string) => {
        mockState.fromCalls.push(table);
        return createChain(table);
      },
    },
  };
});

import { HomePage } from './HomePage';
import { DiscoverPage } from './DiscoverPage';

describe('HomePage & DiscoverPage authenticated vs logged-out rendering', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    mockState.fromCalls = [];
    mockState.roomsData = [];
  });

  afterEach(() => {
    container.remove();
  });

  it('shows clean welcome and Sign In to Explore Rooms on HomePage for logged-out users without querying rooms', async () => {
    mockState.user = null;
    mockState.profile = null;
    mockState.loading = false;

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>,
      );
    });

    expect(mockState.fromCalls).toEqual([]);
    expect(container.textContent).toContain('Welcome to Welcome_game');
    expect(container.textContent).toContain('Sign In to Explore Rooms');
    expect(container.textContent).not.toContain('permission denied');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows Sign In to Explore Rooms on DiscoverPage for logged-out users without querying rooms', async () => {
    mockState.user = null;
    mockState.profile = null;
    mockState.loading = false;

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <DiscoverPage />
        </MemoryRouter>,
      );
    });

    expect(mockState.fromCalls).toEqual([]);
    expect(container.textContent).toContain('Sign In to Explore Rooms');
    expect(container.textContent).not.toContain('permission denied');

    await act(async () => {
      root.unmount();
    });
  });

  it('queries rooms and renders live rooms for authenticated users on HomePage and DiscoverPage', async () => {
    mockState.user = { id: 'auth-user-1', email: 'player@example.com' };
    mockState.profile = { display_name: 'Player One', vip_level: 2 };
    mockState.loading = false;
    mockState.roomsData = [
      {
        id: 'room-1',
        host_id: 'host-1',
        title: 'Squad Lounge',
        description: 'Open mic gaming',
        announcement: 'Welcome!',
        category: 'gaming',
        visibility: 'public',
        max_participants: 12,
        status: 'live',
        livekit_room_name: 'wg_test',
        theme: 'violet',
        is_trending: true,
        participant_count: 3,
        created_at: new Date().toISOString(),
        host: { id: 'host-1', username: 'host1', display_name: 'Host Alpha', avatar_url: null, vip_level: 1 },
      },
    ];

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <HomePage />
          <DiscoverPage />
        </MemoryRouter>,
      );
    });

    expect(mockState.fromCalls).toContain('rooms');
    expect(container.textContent).toContain('Welcome, Player One');
    expect(container.textContent).toContain('Squad Lounge');
    expect(container.textContent).not.toContain('Sign In to Explore Rooms');

    await act(async () => {
      root.unmount();
    });
  });
});
