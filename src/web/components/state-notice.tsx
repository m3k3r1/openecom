// The strip above every page that says where the install and the workspace
// stand, with the one thing to do about it. What it says for each state is
// decided in lib/app-notice.ts.

import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { CircleAlert, Info, type LucideIcon, TriangleAlert } from 'lucide-react';
import { type AppNotice, type NoticeAction, noticeFor } from '../lib/app-notice';
import { appStateQuery } from '../lib/queries';
import { Alert, AlertDescription } from './ui/alert';

// The tone is never told by colour alone: each has an icon of its own, next to the text.
const TONE_ICONS: Record<AppNotice['tone'], LucideIcon> = {
  info: Info,
  warning: TriangleAlert,
  destructive: CircleAlert,
};

const LINK_CLASS = 'font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline';

function ActionLink({ action }: { action: NoticeAction }) {
  if (action.kind === 'external') {
    return (
      <a href={action.href} target="_blank" rel="noreferrer" className={LINK_CLASS}>
        {action.label}
      </a>
    );
  }
  return (
    <Link to={action.to} className={LINK_CLASS}>
      {action.label}
    </Link>
  );
}

/** The notice for the current state of the app, or null while it is loading or nothing stands in the way. */
export function useAppNotice(): AppNotice | null {
  const { data } = useQuery(appStateQuery);
  return data ? noticeFor(data) : null;
}

/** Why a competitor cannot be added now, or null when it can. Pass it to a control as its `blockedReason`. */
export function useAddingBlocked(): string | null {
  return useAppNotice()?.blocksAdding ?? null;
}

export function StateNotice() {
  const notice = useAppNotice();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (!notice) return null;

  const Icon = TONE_ICONS[notice.tone];
  // A link to the page the user is on already leads nowhere, so it is left out there.
  const actions = [notice.action, notice.secondaryAction].filter(
    (action): action is NoticeAction => action !== null && !(action.kind === 'page' && action.to === pathname),
  );

  return (
    <Alert variant={notice.tone} strip className="shrink-0" data-state={notice.state}>
      <Icon className="size-4 shrink-0" aria-hidden />
      <AlertDescription className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-foreground">
        <span>{notice.message}</span>
        {actions.map((action) => (
          <ActionLink key={action.label} action={action} />
        ))}
      </AlertDescription>
    </Alert>
  );
}
