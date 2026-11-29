import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

/** The name of a field, above it. */
export function Label({ className, ...props }: ComponentProps<'label'>) {
  return (
    <label
      data-slot="label"
      className={cn('flex w-fit items-center gap-2 text-sm leading-snug font-medium select-none', className)}
      {...props}
    />
  );
}

/** A line under a field that says what to enter. */
export function FieldHint({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-xs leading-normal text-muted-foreground', className)} {...props} />;
}

/** A line under a field or a form that says what went wrong. */
export function FieldError({ className, ...props }: ComponentProps<'p'>) {
  return <p role="alert" className={cn('text-sm text-destructive', className)} {...props} />;
}
