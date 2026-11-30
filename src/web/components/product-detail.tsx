// The view of one product, in a dialog: its state and price, the ads that
// lead to it, what its checks found over time, and what the store's Shopify
// data says about it.
//
// The name of the product and everything in the last block were written by
// the competitor's store. All of it is shown as plain text, and nothing of it
// becomes a link. The one link here is the product's own address, and only
// when that is an http or https address. An image is an address the store
// gave: it is loaded only from an https address, with no referrer, and it is
// taken away when it does not load.

import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  CreativeSummary,
  PriceObservation,
  ProductDetail,
  ProductDetails,
  ProductVariantDetail,
} from '../../shared/types';
import { hasCode } from '../lib/api';
import { cn } from '../lib/cn';
import { countOf, formatDate, formatDateTime, formatNumber, formatPrice, productLabel, safeHref } from '../lib/format';
import { productQuery } from '../lib/queries';
import { groupVersions } from '../lib/versions';
import { CreativeCard, Price, ProductStateBadge, productStateWords } from './creative-card';
import { CreativeDetailDialog } from './creative-detail';
import { QueryErrorState } from './empty-state';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Skeleton } from './ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

/**
 * Holds what closes the detail of an ad while one is open over the product,
 * and null while none is. The Escape key is then for that detail alone. The
 * dialog of the product asks here, because for a moment after the detail
 * opens both dialogs listen for the key, and the product would close with it.
 */
type OpenDetail = RefObject<(() => void) | null>;

// A long list shows this much at first, and the rest on request.
const VARIANTS_SHOWN = 8;
const TAGS_SHOWN = 12;
// A description longer than this, or with more lines, is clamped until it is asked for.
const DESCRIPTION_CHARACTERS = 320;
const DESCRIPTION_LINES = 4;

/** One block of the view, with its heading and what the heading counts. */
function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h3 id={titleId} className="text-sm font-medium">
          {title}
        </h3>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm break-words">{children}</dd>
    </div>
  );
}

/** A price with the price from before a discount beside it, when the store shows one that differs. */
function PriceWithCompare({
  price,
  compareAtPrice,
  currency,
}: {
  price: string;
  compareAtPrice: string | null;
  currency: string | null;
}) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <span className="font-mono text-sm tabular-nums">{price}</span>
      {compareAtPrice !== null ? (
        <span className="text-xs text-muted-foreground">
          was <Price amount={compareAtPrice} currency={currency} className="line-through" />
        </span>
      ) : null}
    </span>
  );
}

/** Whether two prices are the same number. `48.00` and `48.0` are. A price that is no number is compared as text. */
function samePrice(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const [first, second] = [Number(a), Number(b)];
  return Number.isFinite(first) && Number.isFinite(second) ? first === second : a === b;
}

/** The lowest price, and the highest as well when the variants do not all cost the same. */
function priceRange(priced: Pick<PriceObservation, 'lowestPrice' | 'highestPrice' | 'currency'>): string {
  const lowest = formatPrice(priced.lowestPrice, priced.currency);
  const differs = priced.highestPrice !== null && !samePrice(priced.highestPrice, priced.lowestPrice);
  return differs ? `${lowest} to ${formatPrice(priced.highestPrice, priced.currency)}` : lowest;
}

/** The compare-at price when it says something: there is one, and it is not the price itself. */
function comparePrice(compareAtPrice: string | null, price: string | null): string | null {
  return compareAtPrice !== null && compareAtPrice !== price ? compareAtPrice : null;
}

/**
 * What the last check means for what the view shows, in plain words. Nothing
 * for a product whose last check read it.
 */
function stateSentence(product: ProductDetail): string | null {
  const lastRead =
    product.lastObservedAt === null
      ? ''
      : ` What shows here is from the last check that read it, on ${formatDate(product.lastObservedAt)}.`;
  if (product.state === 'unreadable') {
    return `The last check could not read this product. It is tried again at the next refresh.${lastRead}`;
  }
  if (product.state === 'removed') return `The store has no page at this address any more.${lastRead}`;
  if (product.state === 'not_shopify') {
    return `The page at this address holds no Shopify product, so there is no price to read.${lastRead}`;
  }
  if (product.state === 'unknown') return 'No check has read this product yet. The next refresh reads it.';
  return null;
}

function Head({ product }: { product: ProductDetail }) {
  const href = safeHref(product.url);
  const sentence = stateSentence(product);
  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <DialogTitle className="leading-snug break-words">{productLabel(product)}</DialogTitle>
          <ProductStateBadge state={product.state} />
        </div>
        <DialogDescription data-slot="product-state">
          {sentence ?? 'The price and the availability are what the last check found.'}
        </DialogDescription>
      </DialogHeader>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Item label="Price">
          {product.lowestPrice === null ? (
            'Not known'
          ) : (
            <PriceWithCompare
              price={priceRange(product)}
              compareAtPrice={comparePrice(product.compareAtPrice, product.lowestPrice)}
              currency={product.currency}
            />
          )}
        </Item>
        <Item label="Availability">{productStateWords(product.state)}</Item>
        <Item label="Last checked">
          {product.lastCheckedAt === null ? 'Never' : formatDateTime(product.lastCheckedAt)}
        </Item>
        {href ? (
          <Item label="Product page">
            <a
              href={href}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
            >
              View on the store
              <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </a>
          </Item>
        ) : null}
      </dl>
    </>
  );
}

/** The cards of some ads, with the versions of one ad as one card. */
function CreativeCards({
  creatives,
  now,
  onOpen,
}: {
  creatives: CreativeSummary[];
  now: number;
  onOpen: (creative: CreativeSummary) => void;
}) {
  const groups = useMemo(() => groupVersions(creatives), [creatives]);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {groups.map((group) => (
        <CreativeCard
          key={group.lead.id}
          creative={group.lead}
          versions={group.versionCount}
          now={now}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

/** How many ads a list of cards stands for, with the number of cards when versions share one. */
function countWithGroups(total: number, shown: CreativeSummary[], one: string): string {
  const groups = groupVersions(shown).length;
  const counted = countOf(total, one);
  return groups < shown.length ? `${counted} in ${countOf(groups, 'group')}` : counted;
}

function LinkedCreatives({
  competitorId,
  product,
  now,
  openDetail,
}: {
  competitorId: string;
  product: ProductDetail;
  now: number;
  openDetail: OpenDetail;
}) {
  const { live, liveTotal, stopped, stoppedTotal } = product.linkedCreatives;
  const [stoppedOpen, setStoppedOpen] = useState(false);
  const [opened, setOpened] = useState<CreativeSummary | null>(null);
  const stoppedId = useId();

  useEffect(() => {
    openDetail.current = opened ? () => setOpened(null) : null;
    return () => {
      openDetail.current = null;
    };
  }, [opened, openDetail]);

  return (
    <Section
      title="Ads that lead here"
      note={liveTotal > 0 ? countWithGroups(liveTotal, live, 'running ad') : undefined}
    >
      {liveTotal === 0 && stoppedTotal === 0 ? (
        <p className="text-sm text-muted-foreground">No ad that the app holds leads to this product.</p>
      ) : null}
      {liveTotal === 0 && stoppedTotal > 0 ? (
        <p className="text-sm text-muted-foreground">No ad that leads to this product runs now.</p>
      ) : null}

      {live.length > 0 ? <CreativeCards creatives={live} now={now} onOpen={setOpened} /> : null}
      {liveTotal > live.length ? (
        <p className="text-xs text-muted-foreground">
          The {formatNumber(live.length)} that started last are shown, of {countOf(liveTotal, 'running ad')}. The Live
          ads tab has them all.
        </p>
      ) : null}

      {stoppedTotal > 0 ? (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            aria-expanded={stoppedOpen}
            aria-controls={stoppedOpen ? stoppedId : undefined}
            onClick={() => setStoppedOpen((open) => !open)}
            className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {stoppedOpen ? (
              <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            {countOf(stoppedTotal, 'stopped ad')}
          </button>
          {stoppedOpen ? (
            <div id={stoppedId} className="flex flex-col gap-3">
              <CreativeCards creatives={stopped} now={now} onOpen={setOpened} />
              {stoppedTotal > stopped.length ? (
                <p className="text-xs text-muted-foreground">
                  The {formatNumber(stopped.length)} that started last are shown, of {countOf(stoppedTotal, 'stopped ad')}
                  .
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <CreativeDetailDialog
        competitorId={competitorId}
        creative={opened}
        now={now}
        onClose={() => setOpened(null)}
      />
    </Section>
  );
}

/** A run of checks, one after the other, that all found the same. */
export interface PricePeriod {
  /** The first and the last check of the run, in milliseconds since 1970. */
  from: number;
  to: number;
  checks: number;
  /** What every check of the run found. */
  seen: PriceObservation;
}

function sameFinding(a: PriceObservation, b: PriceObservation): boolean {
  return (
    a.state === b.state &&
    a.currency === b.currency &&
    samePrice(a.lowestPrice, b.lowestPrice) &&
    samePrice(a.highestPrice, b.highestPrice) &&
    samePrice(a.compareAtPrice, b.compareAtPrice)
  );
}

/**
 * The checks of a product as runs of checks that found the same, the newest
 * run first. A product that is checked every day and changes once a month
 * would be thirty lines that say one thing otherwise.
 */
export function pricePeriods(history: PriceObservation[]): PricePeriod[] {
  const periods: PricePeriod[] = [];
  for (const seen of [...history].sort((a, b) => b.observedAt - a.observedAt)) {
    const last = periods.at(-1);
    if (last && sameFinding(last.seen, seen)) {
      last.from = seen.observedAt;
      last.checks += 1;
    } else {
      periods.push({ from: seen.observedAt, to: seen.observedAt, checks: 1, seen });
    }
  }
  return periods;
}

/** When a run of checks was: one day, a span of days, or since a day for the run that still holds. */
function periodDates(period: PricePeriod, newest: boolean): string {
  const [from, to] = [formatDate(period.from), formatDate(period.to)];
  if (period.checks === 1 || from === to) return from;
  return newest ? `Since ${from}` : `${from} to ${to}`;
}

function PriceHistory({ product }: { product: ProductDetail }) {
  const periods = useMemo(() => pricePeriods(product.priceHistory), [product.priceHistory]);
  const cut = product.priceHistoryTotal > product.priceHistory.length;

  return (
    <Section title="Price history" note={periods.length === 1 && !cut ? 'No change seen yet' : undefined}>
      {periods.length === 0 ? (
        <p className="text-sm text-muted-foreground">No check has read a price yet.</p>
      ) : (
        <ul data-slot="price-history" className="divide-y divide-border rounded-lg border border-border">
          {periods.map((period, index) => {
            const { seen } = period;
            return (
              <li key={period.to} className="flex flex-col gap-1 px-3 py-2 text-sm">
                <span className="flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-muted-foreground">
                  <span>{periodDates(period, index === 0)}</span>
                  <span className="tabular-nums">{countOf(period.checks, 'check')}</span>
                </span>
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {seen.lowestPrice === null ? null : (
                    <PriceWithCompare
                      price={priceRange(seen)}
                      compareAtPrice={comparePrice(seen.compareAtPrice, seen.lowestPrice)}
                      currency={seen.currency}
                    />
                  )}
                  <span>{productStateWords(seen.state)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {cut ? (
        <p className="text-xs text-muted-foreground">
          The {formatNumber(product.priceHistory.length)} newest of {countOf(product.priceHistoryTotal, 'check')} are
          shown.
        </p>
      ) : null}
    </Section>
  );
}

/** Whether an address the store gave may be loaded as an image: only an https one. */
function isHttps(address: string): boolean {
  try {
    return new URL(address).protocol === 'https:';
  } catch {
    return false;
  }
}

/** One image of the store. It is gone from the page once it fails to load. */
function StoreImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-16 rounded-md border border-border bg-foreground/5 object-cover"
    />
  );
}

/** A button that shows the rest of a long list, or hides it again. */
function ShowAll({
  open,
  onToggle,
  total,
  noun,
}: {
  open: boolean;
  onToggle: () => void;
  total: number;
  noun: string;
}) {
  return (
    <Button variant="outline" size="sm" className="w-fit" aria-expanded={open} onClick={onToggle}>
      {open ? `Show fewer ${noun}` : `Show all ${formatNumber(total)} ${noun}`}
    </Button>
  );
}

function variantAvailability(variant: ProductVariantDetail): string {
  if (variant.available === null) return 'Not known';
  return variant.available ? 'In stock' : 'Out of stock';
}

function Variants({ product, details }: { product: ProductDetail; details: ProductDetails }) {
  const [all, setAll] = useState(false);
  const { variants } = details;
  if (variants.length === 0) return null;

  // Most stores publish no quantity, and a column of unknowns says nothing.
  const withQuantity = variants.some((variant) => variant.inventoryQuantity !== null);
  const shown = all ? variants : variants.slice(0, VARIANTS_SHOWN);
  const listed = product.variantCount ?? variants.length;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs text-muted-foreground">{countOf(listed, 'variant')}</h4>
      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Variant</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead>Availability</TableHead>
              {withQuantity ? <TableHead className="text-right">Quantity</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((variant) => (
              <TableRow key={variant.id}>
                <TableCell className="min-w-32 font-medium break-words">{variant.title ?? 'No title'}</TableCell>
                <TableCell className="min-w-28 font-mono text-xs break-all text-muted-foreground">
                  {variant.sku ?? 'None'}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <span className="inline-flex flex-col items-end">
                    <span className="font-mono text-sm tabular-nums">
                      {formatPrice(variant.price, product.currency)}
                    </span>
                    {comparePrice(variant.compareAtPrice, variant.price) !== null ? (
                      <span className="text-xs text-muted-foreground">
                        was{' '}
                        <Price
                          amount={variant.compareAtPrice ?? ''}
                          currency={product.currency}
                          className="line-through"
                        />
                      </span>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">{variantAvailability(variant)}</TableCell>
                {withQuantity ? (
                  <TableCell className="text-right font-mono tabular-nums">
                    {variant.inventoryQuantity === null ? (
                      <span className="font-sans text-muted-foreground">Not known</span>
                    ) : (
                      formatNumber(variant.inventoryQuantity)
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {variants.length > VARIANTS_SHOWN ? (
        <ShowAll open={all} onToggle={() => setAll((open) => !open)} total={variants.length} noun="variants" />
      ) : null}
      {listed > variants.length ? (
        <p className="text-xs text-muted-foreground">
          The store lists {countOf(listed, 'variant')}. The first {formatNumber(variants.length)} are kept.
        </p>
      ) : null}
    </div>
  );
}

function Tags({ tags }: { tags: string[] }) {
  const [all, setAll] = useState(false);
  if (tags.length === 0) return null;
  const shown = all ? tags : tags.slice(0, TAGS_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs text-muted-foreground">{countOf(tags.length, 'tag')}</h4>
      <div data-slot="product-tags" className="flex flex-wrap gap-1.5">
        {shown.map((tag, index) => (
          // A store can list one tag twice, so the place is part of the key.
          <Badge key={`${index}-${tag}`} variant="outline" className="h-auto max-w-full whitespace-normal break-all">
            {tag}
          </Badge>
        ))}
      </div>
      {tags.length > TAGS_SHOWN ? (
        <ShowAll open={all} onToggle={() => setAll((open) => !open)} total={tags.length} noun="tags" />
      ) : null}
    </div>
  );
}

function Description({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > DESCRIPTION_CHARACTERS || text.split('\n').length > DESCRIPTION_LINES;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs text-muted-foreground">Description</h4>
      <p className={cn('text-sm break-words whitespace-pre-wrap', long && !all && 'line-clamp-4')}>{text}</p>
      {long ? (
        <Button variant="outline" size="sm" className="w-fit" aria-expanded={all} onClick={() => setAll((open) => !open)}>
          {all ? 'Show less' : 'Show more'}
        </Button>
      ) : null}
    </div>
  );
}

function ratingText(rating: number, reviewCount: number | null): string {
  const stars = formatNumber(rating);
  return reviewCount === null ? stars : `${stars} from ${countOf(reviewCount, 'review')}`;
}

function StoreData({ product }: { product: ProductDetail }) {
  const { details } = product;
  const title = "From the store's Shopify data";
  if (details === null) {
    return (
      <Section title={title}>
        <p className="text-sm text-muted-foreground">
          Not known yet. The next refresh that reads this product fills this in.
        </p>
      </Section>
    );
  }

  const images = details.images.filter(isHttps);
  const facts = [
    product.brand === null ? null : (
      <Item key="brand" label="Brand">
        {product.brand}
      </Item>
    ),
    product.productType === null ? null : (
      <Item key="type" label="Type">
        {product.productType}
      </Item>
    ),
    details.rating === null ? null : (
      <Item key="rating" label="Rating">
        {ratingText(details.rating, details.reviewCount)}
      </Item>
    ),
    ...details.options.map((option, index) => (
      // The name of an option is the store's, and two options can share one.
      <Item key={`option-${index}`} label={option.name}>
        {option.values.join(', ')}
      </Item>
    )),
  ].filter((fact) => fact !== null);
  const nothing =
    facts.length === 0 &&
    details.variants.length === 0 &&
    details.tags.length === 0 &&
    images.length === 0 &&
    details.description === null;

  return (
    <Section
      title={title}
      note={product.lastObservedAt === null ? undefined : `As the store gave it on ${formatDate(product.lastObservedAt)}`}
    >
      {nothing ? <p className="text-sm text-muted-foreground">The store gave nothing more about this product.</p> : null}
      {facts.length > 0 ? <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">{facts}</dl> : null}
      {images.length > 0 ? (
        <div data-slot="product-images" className="flex flex-wrap gap-2">
          {images.map((src, index) => (
            <StoreImage key={src} src={src} alt={`Image ${index + 1} of the product`} />
          ))}
        </div>
      ) : null}
      <Variants product={product} details={details} />
      <Tags tags={details.tags} />
      {details.description === null ? null : <Description text={details.description} />}
    </Section>
  );
}

/**
 * Everything the view shows about one product. It stands inside a dialog. On
 * a wide screen the ads are on one side and what is known about the product
 * on the other, as the detail of an ad puts its files beside its facts.
 */
function ProductView({
  competitorId,
  product,
  now,
  openDetail,
}: {
  competitorId: string;
  product: ProductDetail;
  now: number;
  openDetail: OpenDetail;
}) {
  return (
    <>
      <Head product={product} />
      <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2">
        <LinkedCreatives competitorId={competitorId} product={product} now={now} openDetail={openDetail} />
        <div className="flex min-w-0 flex-col gap-4">
          <PriceHistory product={product} />
          <StoreData product={product} />
        </div>
      </div>
    </>
  );
}

function Loaded({
  competitorId,
  productId,
  now,
  onClose,
  openDetail,
}: {
  competitorId: string;
  productId: string;
  now: number;
  onClose: () => void;
  openDetail: OpenDetail;
}) {
  const product = useQuery(productQuery(competitorId, productId));

  if (product.data) {
    return (
      <ProductView competitorId={competitorId} product={product.data.product} now={now} openDetail={openDetail} />
    );
  }
  if (product.isPending) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Loading the product</DialogTitle>
          <DialogDescription>Its ads, its price history and what the store says about it.</DialogDescription>
        </DialogHeader>
        <Skeleton className="h-64 rounded-lg" aria-hidden />
      </>
    );
  }
  if (hasCode(product.error, 'NOT_FOUND')) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>No such product</DialogTitle>
          <DialogDescription>
            It is not among the products of this competitor. It may belong to another competitor, or the link is old.
          </DialogDescription>
        </DialogHeader>
        <Button variant="outline" className="w-fit" onClick={onClose}>
          Back to the products
        </Button>
      </>
    );
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>The product could not be loaded</DialogTitle>
        <DialogDescription>Nothing was changed. You can try again.</DialogDescription>
      </DialogHeader>
      <QueryErrorState variant="inline" query={product} />
    </>
  );
}

/**
 * Shows the product in a dialog while an id is given, and nothing while it
 * is null. The product is read when the dialog opens, so a link that names a
 * product opens it as well.
 */
export function ProductDetailDialog({
  competitorId,
  productId,
  now,
  onClose,
}: {
  competitorId: string;
  productId: string | null;
  now: number;
  onClose: () => void;
}) {
  const openDetail: OpenDetail = useRef(null);
  return (
    <Dialog open={productId !== null} onOpenChange={(open) => !open && onClose()}>
      {productId !== null ? (
        <DialogContent
          data-product-id={productId}
          className="sm:max-w-3xl lg:max-w-5xl"
          onEscapeKeyDown={(event) => {
            const closeDetail = openDetail.current;
            if (!closeDetail) return;
            // The key closes the detail of the ad, and the product stays.
            event.preventDefault();
            closeDetail();
          }}
        >
          <Loaded
            key={productId}
            competitorId={competitorId}
            productId={productId}
            now={now}
            onClose={onClose}
            openDetail={openDetail}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
