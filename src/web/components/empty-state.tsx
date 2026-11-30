import { CircleAlert, Inbox, type LucideIcon, SearchX } from 'lucide-react';
import type { ReactNode } from 'react';
import { problemMessage } from '../lib/api';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyIcon, EmptyTitle } from './ui/empty';

type EmptyKind = 'no-data' | 'filtered' | 'error';

const KIND_ICONS: Record<EmptyKind, LucideIcon> = {
  'no-data': Inbox,
  filtered: SearchX,
  error: CircleAlert,
};

/**
 * The one empty state: an icon, a title, a body and an action. `kind` says
 * why the region is empty: nothing exists yet, a filter hides every row, or
 * the data failed to load.
 */
export function EmptyState({
  kind = 'no-data',
  icon: Icon = KIND_ICONS[kind],
  title,
  description,
  action,
  variant = 'dashed',
  size,
}: {
  kind?: EmptyKind;
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** `dashed` for sections and lists, `card` for a whole panel, `plain` inside a card or table. */
  variant?: 'dashed' | 'card' | 'plain';
  size?: 'sm' | 'default' | 'lg';
}) {
  return (
    <Empty variant={variant} size={size} role={kind === 'error' ? 'alert' : undefined}>
      <EmptyHeader>
        <EmptyIcon className={kind === 'error' ? 'bg-destructive/10 text-destructive' : undefined}>
          <Icon aria-hidden />
        </EmptyIcon>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/**
 * A failure message with an optional retry.
 *
 * - `inline`: red text and a small button, inside a card or a table.
 * - `card`: a red notice, above or in place of a section.
 * - `page`: a centred block that stands for the whole page content.
 */
export function ErrorState({
  title,
  message,
  onRetry,
  isRetrying = false,
  variant = 'card',
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  isRetrying?: boolean;
  variant?: 'inline' | 'card' | 'page';
}) {
  const button = onRetry ? (
    <Button variant="outline" size={variant === 'page' ? 'default' : 'sm'} pending={isRetrying} onClick={onRetry}>
      Try again
    </Button>
  ) : null;

  if (variant === 'page') {
    return (
      <EmptyState
        kind="error"
        variant="plain"
        size="lg"
        title={title ?? 'Something went wrong'}
        description={message}
        action={button}
      />
    );
  }

  if (variant === 'inline') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-destructive">
        <span>{message}</span>
        {button}
      </div>
    );
  }

  return (
    <Alert variant="destructive" role="alert">
      <CircleAlert aria-hidden />
      <AlertTitle>{title ?? message}</AlertTitle>
      {title ? <AlertDescription>{message}</AlertDescription> : null}
      {button ? <div className="col-start-2 mt-2">{button}</div> : null}
    </Alert>
  );
}

/**
 * The `ErrorState` of a query that failed: the sentence of its failure, and a
 * retry that reads it again. `prefix` is a sentence that goes before it.
 */
export function QueryErrorState({
  query,
  title,
  prefix,
  variant,
}: {
  query: { error: unknown; isFetching: boolean; refetch: () => unknown };
  title?: string;
  prefix?: string;
  variant?: 'inline' | 'card' | 'page';
}) {
  const message = problemMessage(query.error);
  return (
    <ErrorState
      title={title}
      message={prefix ? `${prefix} ${message}` : message}
      onRetry={() => void query.refetch()}
      isRetrying={query.isFetching}
      variant={variant}
    />
  );
}
