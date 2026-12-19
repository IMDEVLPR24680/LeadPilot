/** Pages people reach from emails, with no sign-in (the unsubscribe page). */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-6">
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}
