import { Inbox, Loader2 } from 'lucide-react';
import { ReactNode } from 'react';
import { getApiErrorDetails } from '@/lib/api';
import { RetryState } from './retry-state';

export function LoadingState({
  title = 'Loading...',
  description,
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-4 p-10 text-center">
      <Loader2 className="h-10 w-10 animate-spin text-primary" />
      <div className="space-y-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        {description ? (
          <p className="text-xs text-muted-foreground">{description}</p>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 p-10 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <Inbox className="h-6 w-6" />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-semibold text-foreground">{title}</p>
        {description ? (
          <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({
  title, description, error, code, reason, onRetry, retrying,
}: {
  title?: string;
  description?: string;
  error?: unknown;
  code?: string;
  reason?: string;
  onRetry?: () => unknown;
  retrying?: boolean;
}) {
  const details = error ? getApiErrorDetails(error, description ?? title) : null;
  return <RetryState title={title} message={description ?? details?.message} error={error}
    code={code ?? details?.code} reason={reason ?? details?.reason}
    onRetry={onRetry} retrying={retrying} />;
}

export function AlertMessage({
  tone = 'danger',
  children,
}: {
  tone?: 'danger' | 'success' | 'warning' | 'info';
  children: ReactNode;
}) {
  const toneClass = {
    danger: 'border-danger/30 bg-danger/10 text-danger',
    success: 'border-success/30 bg-success/10 text-success',
    warning: 'border-warning/30 bg-warning/10 text-warning',
    info: 'border-accent/30 bg-accent/10 text-accent',
  }[tone];

  return (
    <div className={`rounded-xl border px-4 py-3 text-sm ${toneClass}`} role="status">
      {children}
    </div>
  );
}
