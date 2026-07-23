'use client';
import { AuthProvider } from '../components/AuthProvider';
import { ToastProvider } from '../components/ToastProvider';
import { OfflineBanner } from '../components/OfflineBanner';

export function Providers({ children }) {
  return (
    <AuthProvider>
      <ToastProvider>
        <OfflineBanner />
        {children}
      </ToastProvider>
    </AuthProvider>
  );
}
