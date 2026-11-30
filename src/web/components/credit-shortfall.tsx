import type { ReactNode } from 'react';
import { formatCreditCost } from '../lib/format';

/** One row of a `<dl>` of figures: its label on the left and the figure on the right. */
export function FigureRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-words">{children}</dd>
    </div>
  );
}

/**
 * What a request that was turned down for too few credits could cost, and
 * what the account has, as two rows for a `<dl>`. A figure the server did not
 * give is "Not known". `rate` is what a credit costs in millionths of a
 * dollar, or null on a server that bills nobody, where the figures are
 * credits alone.
 */
export function CreditShortfallFigures({
  needed,
  balance,
  rate,
}: {
  needed: number | null;
  balance: number | null;
  rate: number | null;
}) {
  return (
    <>
      <FigureRow label="Needed">{needed === null ? 'Not known' : `up to ${formatCreditCost(needed, rate)}`}</FigureRow>
      <FigureRow label="Balance">{balance === null ? 'Not known' : formatCreditCost(balance, rate)}</FigureRow>
    </>
  );
}
