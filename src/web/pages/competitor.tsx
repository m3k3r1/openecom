// The page of one competitor, at /competitors/<id>: its name and state on
// top, what the Ad Library says about its page, then its timeline, its live
// ads, its products and its settings as views of one page. The view is in the
// address, so a link can open one. A product that is opened over the list of
// products is in the address too, so a link or a reload opens it again and
// the browser's back button closes it.

import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { ChevronRight, CirclePause, ExternalLink, Info, TriangleAlert } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { CompetitorSettings } from '../components/competitor-settings';
import { CompetitorBadges, isOnFirstLoad, staleSentence } from '../components/competitor-state';
import { CreativeCard, Price, ProductStateBadge } from '../components/creative-card';
import { CreativeDetailDialog } from '../components/creative-detail';
import { EmptyState, QueryErrorState } from '../components/empty-state';
import { PageDetailsBlock } from '../components/page-details';
import { BackLink, PageFrame, PageHeader } from '../components/page-header';
import { PageRequest } from '../components/page-request';
import { ProductDetailDialog } from '../components/product-detail';
import { useAppNotice } from '../components/state-notice';
import { type KindFilter, Timeline } from '../components/timeline';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { buttonVariants } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { Spinner } from '../components/ui/spinner';
import { Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { hasCode } from '../lib/api';
import { cn } from '../lib/cn';
import { countryName } from '../lib/countries';
import {
  countOf,
  formatDate,
  formatInterval,
  formatNumber,
  formatPrice,
  formatRelative,
  pageName,
  productLabel,
  safeHref,
} from '../lib/format';
import { competitorQuery, creativeGroupsQuery, productsQuery, timelineQuery } from '../lib/queries';
import type { CompetitorDetail, CreativeSummary, TrackedProduct } from '../../shared/types';

/** The views of the page. The name is the `view` of the address. */
export const COMPETITOR_VIEWS = ['timeline', 'creatives', 'products', 'settings'] as const;
export type CompetitorView = (typeof COMPETITOR_VIEWS)[number];

const route = getRouteApi('/app/competitors/$competitorId');

// While a first load runs, the page looks again this often for what it has read so far.
const FIRST_LOAD_POLL_MS = 3000;

/** The sentence a store that is not on Shopify is explained with. */
const SHOPIFY_ONLY = 'Product data is read from Shopify stores only.';

function metaLine(competitor: CompetitorDetail, now: number): string {
  const parts = [
    competitor.storeDomain ?? 'No store, ads only',
    competitor.page ? pageName(competitor.page) : 'No page yet',
    countryName(competitor.country),
  ];
  if (competitor.state === 'active') parts.push(formatInterval(competitor.refreshIntervalHours));
  if (competitor.lastSuccessAt !== null) parts.push(`Last refresh ${formatRelative(competitor.lastSuccessAt, now)}`);
  return parts.join(' · ');
}

function Notices({ competitor }: { competitor: CompetitorDetail }) {
  const stale = staleSentence(competitor);
  return (
    <>
      {competitor.missingProductData === 'store_not_shopify' ? (
        <Alert variant="info" data-slot="shopify-only">
          <Info aria-hidden />
          <AlertTitle>{SHOPIFY_ONLY}</AlertTitle>
          <AlertDescription>
            {competitor.storeDomain ?? 'This store'} is not on Shopify, so its ads show with their start dates and run
            lengths, and with no prices and no availability.
          </AlertDescription>
        </Alert>
      ) : null}
      {stale ? (
        <Alert variant="warning">
          <TriangleAlert aria-hidden />
          <AlertTitle>This competitor may be out of date</AlertTitle>
          <AlertDescription>{stale} The next refresh tries again.</AlertDescription>
        </Alert>
      ) : null}
      {competitor.state === 'paused' ? (
        <Alert>
          <CirclePause aria-hidden />
          <AlertTitle>Paused</AlertTitle>
          <AlertDescription>
            No refresh runs and no credits are used. Resume it in its settings to pick up where it stopped.
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

/** Shown in place of an empty timeline while the first load of a competitor runs. */
function FirstLoadProgress({ competitor, loaded }: { competitor: CompetitorDetail; loaded: number | null }) {
  const notice = useAppNotice();
  const waiting = notice?.blocksAdding ?? null;
  return (
    <section
      data-slot="first-load"
      aria-live="polite"
      className="flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-10 text-center text-sm shadow-sm"
    >
      <span className="flex size-10 items-center justify-center rounded-lg bg-foreground/5 text-muted-foreground">
        {waiting ? <TriangleAlert className="size-5" aria-hidden /> : <Spinner className="size-5" aria-hidden />}
      </span>
      <div className="max-w-md space-y-1">
        <h2 className="text-sm font-semibold tracking-tight">
          {waiting ? 'The first load is waiting' : `Loading the ads of ${competitor.name} for the first time`}
        </h2>
        <p className="text-muted-foreground">
          {waiting ??
            'Its live ads, the ads it ran before and the products behind them are being read. The timeline shows here once the first load is through. A page with many ads takes a few minutes.'}
        </p>
      </div>
      {waiting ? null : (
        <div className="w-full max-w-xs space-y-2">
          <div
            role="progressbar"
            aria-label="First load"
            aria-valuetext={loaded === null ? 'Starting' : `${countOf(loaded, 'ad')} loaded so far`}
            className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
          >
            <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {loaded === null || loaded === 0 ? 'Starting' : `${countOf(loaded, 'ad')} loaded so far`}
          </p>
        </div>
      )}
    </section>
  );
}

function TimelineView({ competitor, now }: { competitor: CompetitorDetail; now: number }) {
  const firstLoad = isOnFirstLoad(competitor);
  // The kind the timeline is narrowed to. The server picks its entries out of the whole timeline.
  const [kind, setKind] = useState<KindFilter>('all');
  const timeline = useInfiniteQuery({
    ...timelineQuery(competitor.id, kind === 'all' ? undefined : kind),
    enabled: competitor.state !== 'needs_page' && !firstLoad,
    // The entries of the kind before stay in place until those of the new kind are here.
    placeholderData: keepPreviousData,
  });
  // What the first load has stored so far is the only sign of its progress.
  const loading = useQuery({
    ...creativeGroupsQuery(competitor.id),
    enabled: firstLoad,
    refetchInterval: firstLoad ? FIRST_LOAD_POLL_MS : false,
  });
  // One list for as long as the pages are the same, so the timeline groups its entries once.
  const entries = useMemo(() => timeline.data?.pages.flatMap((page) => page.events) ?? [], [timeline.data]);

  if (competitor.state === 'needs_page') return <PageRequest competitor={competitor} />;
  if (firstLoad) return <FirstLoadProgress competitor={competitor} loaded={loading.data?.creativesTotal ?? null} />;

  if (timeline.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (timeline.isError && !timeline.data) {
    return <QueryErrorState title="The timeline could not be loaded" query={timeline} />;
  }

  return (
    <Timeline
      competitorId={competitor.id}
      entries={entries}
      now={now}
      kind={kind}
      onKindChange={setKind}
      changingKind={timeline.isPlaceholderData}
      hasMore={timeline.hasNextPage}
      loadingMore={timeline.isFetchingNextPage}
      onLoadMore={() => void timeline.fetchNextPage()}
    />
  );
}

function CreativesView({ competitor, now }: { competitor: CompetitorDetail; now: number }) {
  // The versions of one ad come as one group, so the page holds one card for each group.
  const live = useQuery({
    ...creativeGroupsQuery(competitor.id, 'live'),
    refetchInterval: isOnFirstLoad(competitor) ? FIRST_LOAD_POLL_MS : false,
  });
  const [opened, setOpened] = useState<CreativeSummary | null>(null);

  if (live.isPending) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="aspect-[3/4] rounded-xl" />
        ))}
      </div>
    );
  }
  if (live.isError) return <QueryErrorState title="The ads could not be loaded" query={live} />;
  if (live.data.groups.length === 0) {
    return (
      <EmptyState
        variant="card"
        title="No ad is running now"
        description={
          isOnFirstLoad(competitor)
            ? 'The first load is still reading its ads.'
            : 'When this competitor starts an ad, the next refresh shows it here. Stopped ads stay on the timeline.'
        }
      />
    );
  }
  const { groups, creativesTotal } = live.data;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p data-slot="creative-count" className="text-sm text-muted-foreground">
          {countOf(creativesTotal, 'ad')} in {countOf(groups.length, 'group')}
        </p>
        <p className="text-xs text-muted-foreground">
          The ads that the Ad Library counts as versions of one ad share a card.
        </p>
      </div>
      <div data-slot="creative-grid" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {groups.map((group) => (
          <CreativeCard
            key={group.lead.id}
            creative={group.lead}
            versions={group.versionCount}
            now={now}
            onOpen={setOpened}
          />
        ))}
      </div>
      <CreativeDetailDialog
        competitorId={competitor.id}
        creative={opened}
        now={now}
        onClose={() => setOpened(null)}
      />
    </div>
  );
}

/** The lowest price of a product, and the highest as well when its variants differ. */
function priceText(product: TrackedProduct): string {
  const lowest = formatPrice(product.lowestPrice, product.currency);
  const range = product.highestPrice !== null && product.highestPrice !== product.lowestPrice;
  return range ? `${lowest} to ${formatPrice(product.highestPrice, product.currency)}` : lowest;
}

/** Whether the store shows a price from before a discount that differs from the price now. */
function hasComparePrice(product: TrackedProduct): boolean {
  return product.compareAtPrice !== null && product.compareAtPrice !== product.lowestPrice;
}

/** Opens a product from a click on its row, unless the click was on a link of the row or selected text. */
function openOnClick(event: MouseEvent<HTMLElement>, open: () => void): void {
  if ((event.target as HTMLElement).closest('a, button')) return;
  if (window.getSelection()?.isCollapsed === false) return;
  open();
}

/** Opens a product from the keyboard while its row has the focus. A key on a link of the row is the link's. */
function openOnKey(event: KeyboardEvent<HTMLElement>, open: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  open();
}

/** What makes a row of the list of products open its product: by a click, and by Enter or Space while it has the focus. */
function rowThatOpens(product: TrackedProduct, onOpen: (productId: string) => void) {
  const open = () => onOpen(product.id);
  return {
    'data-product-id': product.id,
    tabIndex: 0,
    'aria-haspopup': 'dialog' as const,
    onClick: (event: MouseEvent<HTMLElement>) => openOnClick(event, open),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => openOnKey(event, open),
  };
}

// A row that opens says so by its pointer, and shows where the focus is.
const ROW_THAT_OPENS =
  'cursor-pointer focus-visible:bg-foreground/[0.05] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

function ProductsView({
  competitor,
  now,
  openedId,
  onOpen,
  onClose,
}: {
  competitor: CompetitorDetail;
  now: number;
  /** The product that is open over the list. Null when none is. */
  openedId: string | null;
  onOpen: (productId: string) => void;
  onClose: () => void;
}) {
  const products = useQuery(productsQuery(competitor.id));
  // A product can be opened by its address before the list is here, and when the list is empty.
  const opened = (
    <ProductDetailDialog competitorId={competitor.id} productId={openedId} now={now} onClose={onClose} />
  );

  if (products.isPending) {
    return (
      <>
        <Skeleton className="h-64 rounded-xl" />
        {opened}
      </>
    );
  }

  if (products.isError) {
    return (
      <>
        <QueryErrorState title="The products could not be loaded" query={products} />
        {opened}
      </>
    );
  }
  if (products.data.products.length === 0) {
    return (
      <>
        <EmptyState
          variant="card"
          title="No products yet"
          description={
            competitor.storeDomain === null
              ? 'This competitor is tracked by its ads alone. Add its store address in the settings to track its products and prices.'
              : 'A product shows here once an ad links to its page on the store.'
          }
        />
        {opened}
      </>
    );
  }

  return (
    <TableCard data-slot="product-table">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <span className="text-sm text-muted-foreground">{countOf(products.data.products.length, 'product')}</span>
        <span className="text-xs text-muted-foreground">
          The products that the most live ads lead to come first. Open one to see its ads, its price history and what
          the store says about it.
        </span>
      </div>
      {/* A phone has no room for five columns, so each product is a short block there. */}
      <ul className="divide-y divide-border sm:hidden">
        {products.data.products.map((product) => {
          const href = safeHref(product.url);
          return (
            <li
              key={product.id}
              {...rowThatOpens(product, onOpen)}
              className={cn('flex flex-col gap-1 px-4 py-3 text-sm hover:bg-foreground/[0.03]', ROW_THAT_OPENS)}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                {href ? (
                  <a href={href} target="_blank" rel="noreferrer" className="font-medium underline-offset-4 hover:underline">
                    {productLabel(product)}
                  </a>
                ) : (
                  <span className="font-medium">{productLabel(product)}</span>
                )}
                <span className="flex items-center gap-1.5">
                  <ProductStateBadge state={product.state} />
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </span>
              </div>
              {product.lowestPrice === null ? null : (
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-sm tabular-nums">{priceText(product)}</span>
                  {hasComparePrice(product) ? (
                    <span className="text-xs text-muted-foreground">
                      was <Price amount={product.compareAtPrice ?? ''} currency={product.currency} className="line-through" />
                    </span>
                  ) : null}
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                {countOf(product.liveCreatives, 'live ad')}
                {product.lastObservedAt === null ? '' : ` · checked ${formatDate(product.lastObservedAt)}`}
              </p>
            </li>
          );
        })}
      </ul>
      <Table className="hidden sm:table">
        <TableHeader>
          <TableRow>
            <TableHead>Product</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead>Availability</TableHead>
            <TableHead className="text-right">Live ads</TableHead>
            <TableHead className="text-right">Last checked</TableHead>
            <TableHead className="w-8">
              <span className="sr-only">Opens the product</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {products.data.products.map((product) => {
            const href = safeHref(product.url);
            return (
              <TableRow key={product.id} {...rowThatOpens(product, onOpen)} className={ROW_THAT_OPENS}>
                <TableCell className="min-w-48">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer" className="font-medium underline-offset-4 hover:underline">
                      {productLabel(product)}
                    </a>
                  ) : (
                    <span className="font-medium">{productLabel(product)}</span>
                  )}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  {product.lowestPrice === null ? (
                    <span className="text-muted-foreground">Not known</span>
                  ) : (
                    <span className="inline-flex flex-col items-end">
                      <span className="font-mono text-sm tabular-nums">{priceText(product)}</span>
                      {hasComparePrice(product) ? (
                        <span className="text-xs text-muted-foreground">
                          was <Price amount={product.compareAtPrice ?? ''} currency={product.currency} className="line-through" />
                        </span>
                      ) : null}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {/* A product no check has read says why in words, as its detail does. */}
                  <ProductStateBadge state={product.state} />
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">{formatNumber(product.liveCreatives)}</TableCell>
                <TableCell className="text-right whitespace-nowrap text-muted-foreground">
                  {product.lastObservedAt === null ? 'Never' : formatDate(product.lastObservedAt)}
                </TableCell>
                <TableCell className="w-8 text-muted-foreground">
                  <ChevronRight className="size-4" aria-hidden />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {opened}
    </TableCard>
  );
}

function LoadingPage() {
  return (
    <PageFrame>
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-96 rounded-xl" />
    </PageFrame>
  );
}

export function CompetitorPage() {
  const { competitorId } = route.useParams();
  const { view = 'timeline', product: openedProduct = null } = route.useSearch();
  const navigate = route.useNavigate();
  const router = useRouter();
  const [firstLoadSeen, setFirstLoadSeen] = useState(false);
  // True once a product was opened from the list on this page, so that closing it can go back one step.
  const openedFromList = useRef(false);

  /** Opens a product over the list, as a step of its own in the browser's history. */
  const openProduct = (productId: string) => {
    openedFromList.current = true;
    void navigate({ search: { view: 'products', product: productId } });
  };
  /**
   * Closes the product. One that was opened from the list is closed by going
   * back, so the back button does not open it again. One that came with the
   * address has no step before it on this page, so its step is replaced.
   */
  const closeProduct = () => {
    if (openedFromList.current) {
      openedFromList.current = false;
      router.history.back();
    } else {
      void navigate({ search: { view: 'products' }, replace: true });
    }
  };

  const competitor = useQuery({
    ...competitorQuery(competitorId),
    // A first load ends on the server, so the page asks until it has.
    refetchInterval: (query) =>
      query.state.data && isOnFirstLoad(query.state.data.competitor) ? FIRST_LOAD_POLL_MS : false,
  });
  const detail = competitor.data?.competitor;
  const live = useQuery({
    ...creativeGroupsQuery(competitorId, 'live'),
    enabled: detail?.state !== 'needs_page' && !!detail,
  });
  const products = useQuery({ ...productsQuery(competitorId), enabled: !!detail });

  // The counts on the tabs were read while the first load ran, so they are read again when it ends.
  const onFirstLoad = detail ? isOnFirstLoad(detail) : false;
  useEffect(() => {
    if (onFirstLoad) setFirstLoadSeen(true);
    else if (firstLoadSeen) {
      setFirstLoadSeen(false);
      void live.refetch();
      void products.refetch();
    }
  }, [onFirstLoad, firstLoadSeen, live.refetch, products.refetch]);

  if (competitor.isPending) return <LoadingPage />;
  if (!detail) {
    const missing = hasCode(competitor.error, 'NOT_FOUND');
    return (
      <PageFrame>
        <BackLink to="/">Watchlist</BackLink>
        {missing ? (
          <EmptyState
            kind="filtered"
            variant="card"
            size="lg"
            title="No such competitor"
            description="It is not on your watchlist. It may have been removed, or it was one of the sample competitors."
            action={
              <Link to="/" className={buttonVariants({ variant: 'outline' })}>
                Back to the watchlist
              </Link>
            }
          />
        ) : (
          <QueryErrorState variant="page" title="This competitor could not be loaded" query={competitor} />
        )}
      </PageFrame>
    );
  }

  const now = Date.now();
  const storeHref = detail.storeDomain ? safeHref(`https://${detail.storeDomain}`) : undefined;
  const needsPage = detail.state === 'needs_page';

  return (
    <PageFrame>
      <PageHeader
        backLink={<BackLink to="/">Watchlist</BackLink>}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{detail.name}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              <CompetitorBadges competitor={detail} />
            </span>
          </span>
        }
        description={metaLine(detail, now)}
        actions={
          storeHref ? (
            <a href={storeHref} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'outline' })}>
              <ExternalLink aria-hidden />
              Visit store
            </a>
          ) : null
        }
      />

      <Notices competitor={detail} />

      {detail.pageDetails ? <PageDetailsBlock details={detail.pageDetails} /> : null}

      <Tabs
        value={view}
        onValueChange={(next) =>
          void navigate({ search: { view: next === 'timeline' ? undefined : (next as CompetitorView) }, replace: true })
        }
        className="gap-4"
      >
        <div className="overflow-x-auto border-b border-border pb-1">
          <TabsList variant="line" aria-label="Views of this competitor">
            <TabsTrigger value="timeline" className="px-3">
              Timeline
            </TabsTrigger>
            <TabsTrigger value="creatives" className="px-3" disabled={needsPage}>
              Live ads
              {/* The number of ads, however many of them are versions of one. */}
              {live.data ? <span className="text-muted-foreground tabular-nums">{live.data.creativesTotal}</span> : null}
            </TabsTrigger>
            <TabsTrigger value="products" className="px-3" disabled={needsPage}>
              Products
              {products.data ? (
                <span className="text-muted-foreground tabular-nums">{products.data.products.length}</span>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="settings" className="px-3">
              Settings
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="timeline">
          <TimelineView competitor={detail} now={now} />
        </TabsContent>
        <TabsContent value="creatives">
          <CreativesView competitor={detail} now={now} />
        </TabsContent>
        <TabsContent value="products">
          <ProductsView
            competitor={detail}
            now={now}
            openedId={view === 'products' ? openedProduct : null}
            onOpen={openProduct}
            onClose={closeProduct}
          />
        </TabsContent>
        <TabsContent value="settings">
          {/* A new key makes a new form, so its fields start from the competitor as it is now. */}
          <CompetitorSettings key={`${detail.id}-${detail.country}-${detail.storeDomain}`} competitor={detail} />
        </TabsContent>
      </Tabs>
    </PageFrame>
  );
}
