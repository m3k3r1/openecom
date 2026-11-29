import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface SegmentedItem<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

/** A choice of one among a few, as a row of toggles. Each item says whether it is pressed. */
export function Segmented<T extends string>({
  label,
  items,
  value,
  onChange,
  showLabels = true,
  disabled = false,
}: {
  /** Names the group for a screen reader. */
  label: string;
  items: SegmentedItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** False shows the icons alone. Each item then needs an icon. */
  showLabels?: boolean;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-lg border border-border bg-muted p-0.5">
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          disabled={disabled}
          aria-pressed={item.value === value}
          aria-label={showLabels ? undefined : item.label}
          title={showLabels ? undefined : item.label}
          onClick={() => onChange(item.value)}
          className={cn(
            'inline-flex h-[22px] cursor-pointer items-center justify-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-primary/15 aria-pressed:text-primary [&_svg]:size-3.5 [&_svg]:shrink-0',
          )}
        >
          {item.icon}
          {showLabels ? <span>{item.label}</span> : null}
        </button>
      ))}
    </div>
  );
}
