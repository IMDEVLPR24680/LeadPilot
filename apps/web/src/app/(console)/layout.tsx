import { SessionProvider } from '@/lib/session';
import { Sidebar } from '@/components/sidebar';

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <div className="flex min-h-screen">
        <Sidebar />
        <main className="min-w-0 flex-1 px-8 py-7">{children}</main>
      </div>
    </SessionProvider>
  );
}
