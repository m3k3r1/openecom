// The frame of the pages a visitor signs in, signs up and resets a password
// on: one narrow column in the middle of the screen, with no card around it.

import { Link } from '@tanstack/react-router';
import { Binoculars } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { productName } from '../../shared/name';
import { cn } from '../lib/cn';
import { Button } from './ui/button';
import { Input } from './ui/input';

/** A field of these pages: a white field with 16px text at every width. */
export function AuthInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input className={cn('border-foreground/20 bg-card text-base md:text-base', className)} {...props} />;
}

/** A field of these pages with its name. The name is for a screen reader alone, since the placeholder shows it. */
export function AuthField({ label, ...props }: ComponentProps<typeof AuthInput> & { label: string }) {
  return (
    <div>
      <label htmlFor={props.id} className="sr-only">
        {label}
      </label>
      <AuthInput {...props} />
    </div>
  );
}

/** The button that sends a form of these pages: soft grey, the full width. */
export function AuthSubmit({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      type="submit"
      variant="secondary"
      className={cn(
        'w-full border-border bg-[color-mix(in_oklab,var(--card),var(--foreground)_8%)] font-semibold hover:bg-[color-mix(in_oklab,var(--card),var(--foreground)_12%)]',
        className,
      )}
      {...props}
    />
  );
}

/** The class of a link in the text of these pages. */
export const AUTH_LINK_CLASS = 'text-foreground underline underline-offset-2 transition-colors hover:text-foreground/80';

export function AuthCard({
  title,
  helperText,
  children,
  footer,
}: {
  title: string;
  helperText?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="w-full max-w-xs space-y-6">
      <div className="space-y-3 text-center">
        <Link
          to="/"
          aria-label={`${productName}, to the watchlist`}
          className="mx-auto flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Binoculars className="size-5" aria-hidden />
        </Link>
        <div>
          <h1 className="text-xl font-semibold text-balance">{title}</h1>
          {helperText ? <p className="mt-1 text-sm text-muted-foreground">{helperText}</p> : null}
        </div>
      </div>

      <div className="space-y-4">{children}</div>

      {footer ? <div className="text-center text-sm text-foreground/50">{footer}</div> : null}
    </div>
  );
}

/**
 * The screen around an `AuthCard`. It scrolls by itself, and the card sits in
 * the middle when it fits and stays reachable from top to bottom when it does not.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-[100dvh] flex-col items-center overflow-y-auto bg-background p-4">
      <div className="m-auto flex w-full flex-col items-center">{children}</div>
    </div>
  );
}
