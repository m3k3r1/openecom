import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

// bg-muted is the page background in the light theme, so a muted block would
// not show outside a card. A foreground tint shows on both surfaces.
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn('animate-pulse rounded-md bg-foreground/10', className)}
      {...props}
    />
  );
}
