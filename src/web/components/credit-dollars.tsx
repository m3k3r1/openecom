import { useCreditRate } from '../lib/billing';
import { cn } from '../lib/cn';
import { creditsInDollars } from '../lib/format';

/**
 * What a number of credits costs the account, in dollars, to stand beside the
 * credits. It shows only on a server that bills the account for its usage.
 * Everywhere else it renders nothing, so a figure reads as credits alone.
 */
export function CreditDollars({ credits, className }: { credits: number | null; className?: string }) {
  const rate = useCreditRate();
  if (rate === null || credits === null) return null;
  return (
    <span data-slot="credit-dollars" className={cn('text-muted-foreground tabular-nums', className)}>
      {creditsInDollars(credits, rate)}
    </span>
  );
}
