import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { ToastProvider } from '@/contexts/ToastContext';
import { AppShell } from '@/components/layout/AppShell';
import { HomePage } from '@/pages/HomePage';
import { DiscoverPage } from '@/pages/DiscoverPage';
import { CreateRoomPage } from '@/pages/CreateRoomPage';
import { VoiceRoomPage } from '@/pages/VoiceRoomPage';
import { MessagesPage } from '@/pages/MessagesPage';
import { WalletPage } from '@/pages/WalletPage';
import { VipPage } from '@/pages/VipPage';
import { PkBattlesPage } from '@/pages/PkBattlesPage';
import { RewardsPage } from '@/pages/RewardsPage';
import { LeaderboardPage } from '@/pages/LeaderboardPage';
import { ProfilePage } from '@/pages/ProfilePage';
import { NotificationsPage } from '@/pages/NotificationsPage';
import { AdminPage } from '@/pages/AdminPage';
import { AuthPage } from '@/pages/AuthPage';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <AppShell>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/auth" element={<AuthPage />} />
              <Route path="/discover" element={<DiscoverPage />} />
              <Route path="/create-room" element={<CreateRoomPage />} />
              <Route path="/room/:roomId" element={<VoiceRoomPage />} />
              <Route path="/messages" element={<MessagesPage />} />
              <Route path="/wallet" element={<WalletPage />} />
              <Route path="/vip" element={<VipPage />} />
              <Route path="/pk-battles" element={<PkBattlesPage />} />
              <Route path="/rewards" element={<RewardsPage />} />
              <Route path="/leaderboard" element={<LeaderboardPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/profile/:userId" element={<ProfilePage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </AppShell>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
