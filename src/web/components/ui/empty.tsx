import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

const emptyVariants = cva(
  'group/empty flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl p-6 text-center text-balance',
  {
    variants: {
      variant: {
        plain: '',
        dashed: 'border border-dashed border-border',
        card: 'border border-solid border-border bg-card text-card-foreground shadow-sm',
      },
      size: {
        default: '',
        sm: 'gap-3 rounded-lg p-4',
        lg: 'p-10',
      },
    },
    defaultVariants: { variant: 'plain', size: 'default' },
  },
);

export type EmptyVariants = VariantProps<typeof emptyVariants>;

export function Empty({ className, variant, size, ...props }: ComponentProps<'div'> & EmptyVariants) {
  return (
    <div
      data-slot="empty"
      data-size={size ?? 'default'}
      className={cn(emptyVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export function EmptyHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div data-slot="empty-header" className={cn('flex max-w-sm flex-col items-center gap-2', className)} {...props} />
  );
}

export function EmptyIcon({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-icon"
      className={cn(
        'mb-2 flex size-10 shrink-0 items-center justify-center rounded-lg bg-foreground/5 text-muted-foreground group-data-[size=sm]/empty:mb-0 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-5',
        className,
      )}
      {...props}
    />
  );
}

export function EmptyTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="empty-title" className={cn('text-sm font-semibold tracking-tight', className)} {...props} />;
}

export function EmptyDescription({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-description"
      className={cn(
        'text-sm/relaxed text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary',
        className,
      )}
      {...props}
    />
  );
}

export function EmptyContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="empty-content"
      className={cn('flex w-full max-w-sm min-w-0 flex-col items-center gap-2.5 text-sm text-balance', className)}
      {...props}
    />
  );
}
