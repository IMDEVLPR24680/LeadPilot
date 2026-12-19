import * as React from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

const styles = {
  info: 'border-primary/20 bg-primary/5 text-foreground',
  error: 'border-destructive/30 bg-destructive/5 text-destructive',
  success: 'border-success/30 bg-success/10 text-foreground',
};
const icons = { info: Info, error: AlertTriangle, success: CheckCircle2 };

export function Alert({ variant = 'info', className, children }: { variant?: keyof typeof styles; className?: string; children: React.ReactNode }) {
  const Icon = icons[variant];
  return (
    <div role={variant === 'error' ? 'alert' : 'status'} className={cn('flex gap-2 rounded-md border px-3 py-2 text-sm', styles[variant], className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div>{children}</div>
    </div>
  );
}
