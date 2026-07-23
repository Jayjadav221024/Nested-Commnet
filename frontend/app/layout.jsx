import './globals.css';
import { Providers } from './providers';

export const metadata = {
  title: 'Thread — Nested Comments',
  description: 'Real-time nested comments system',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
