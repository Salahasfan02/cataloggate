import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'CatalogGate',
  description: 'Pre-publish QA gate for retailer product feeds',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
