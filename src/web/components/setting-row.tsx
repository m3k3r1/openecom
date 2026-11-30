import type { ReactNode } from 'react';
import { Button } from './ui/button';

/**
 * One row of a settings section: the name of a setting and a hint on the
 * left, and its control on the right. On a narrow screen the control goes
 * under the name.
 */
export function SettingRow({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <div className="text-sm">{label}</div>
        {hint ? <div className="mt-1 text-sm text-muted-foreground">{hint}</div> : null}
      </div>
      {children ? <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

/**
 * The last row of a settings form: the button that saves it, on the right,
 * with "Saved" before it once a save went through and nothing was changed
 * since. The button is disabled while nothing is changed, and `disabled` adds
 * a reason of the form's own. The label of the button goes in as the child.
 */
export function SaveRow({
  saved,
  changed,
  pending,
  disabled = false,
  children,
}: {
  saved: boolean;
  changed: boolean;
  pending: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-end gap-3">
      {saved && !changed ? (
        <span role="status" className="text-sm text-muted-foreground">
          Saved
        </span>
      ) : null}
      <Button type="submit" variant="outline" pending={pending} disabled={!changed || disabled}>
        {children}
      </Button>
    </div>
  );
}
