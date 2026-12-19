import { Plane } from 'lucide-react';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-sidebar to-[oklch(0.32_0.09_264)] p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-white">
          <span className="flex size-9 items-center justify-center rounded-lg bg-white/15">
            <Plane className="size-5" />
          </span>
          <span className="text-xl font-semibold tracking-tight">LeadPilot</span>
        </div>
        <div className="rounded-xl border bg-card p-6 shadow-xl">{children}</div>
      </div>
    </main>
  );
}
