import { Link } from '@tanstack/react-router';
import { EmptyState } from './empty-state';
import { PageFrame } from './page-header';
import { buttonVariants } from './ui/button';

/** What an address shows that leads to no page of the app, inside the frame of the app. */
export function NotFoundPage() {
  return (
    <PageFrame>
      <EmptyState
        kind="filtered"
        variant="card"
        size="lg"
        title="No such page"
        description="This address leads to no page of the app."
        action={
          <Link to="/" className={buttonVariants({ variant: 'outline' })}>
            Back to the watchlist
          </Link>
        }
      />
    </PageFrame>
  );
}
