import { Compass } from 'lucide-react';
import { EmptyState } from '../components/empty-state';
import { PageFrame, PageHeader } from '../components/page-header';

// The route and the navigation item are here so the page has its place. The
// unit that builds discovery replaces what this page shows.
export function DiscoverPage() {
  return (
    <PageFrame>
      <PageHeader title="Discover" description="Find stores you do not track yet by the ads they run." />
      <EmptyState
        variant="card"
        size="lg"
        icon={Compass}
        title="Coming next"
        description="Searching ads by keyword and adding a store from the results is not built yet."
      />
    </PageFrame>
  );
}
