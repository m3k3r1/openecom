// How one ad is shown: its image or video, its text, how long it has run and
// the products its links lead to. Everything an ad says was written by a
// third party, so it is shown as plain text, and only http and https addresses
// become links.

import { ExternalLink, ImageOff, Play, ShoppingBag, VideoOff } from 'lucide-react';
import { useState } from 'react';
import type { CreativeLink, CreativeMediaItem, CreativeSummary, ProductState, ProductSummary } from '../../shared/types';
import { cn } from '../lib/cn';
import { countOf, formatDate, formatPrice, formatSpan, hostOf, productLabel, safeHref } from '../lib/format';
import { Badge, type BadgeVariant } from './ui/badge';

/** What a creative is called where it needs a name: its title, or the start of its text. */
export function creativeName(creative: Pick<CreativeSummary, 'title' | 'text'>): string {
  const name = creative.title?.trim() || creative.text?.trim() || 'Ad with no text';
  return name.length > 80 ? `${name.slice(0, 77)}...` : name;
}

function placeholderLabel(item: CreativeMediaItem | undefined, failed: boolean): string {
  if (!item) return 'No image';
  const what = item.kind === 'video' ? 'Video' : 'Image';
  if (failed) return `${what} could not be shown`;
  // A missing file is tried again by the next refresh. One that was left out is not.
  return item.state === 'missing' ? `${what} not stored yet` : `${what} not stored`;
}

/** The plain block that stands where a file is not stored or could not be shown. */
function MediaPlaceholder({
  item,
  failed = false,
  showLabel,
  className,
}: {
  item: CreativeMediaItem | undefined;
  failed?: boolean;
  showLabel: boolean;
  className?: string;
}) {
  const Icon = item?.kind === 'video' ? VideoOff : ImageOff;
  const label = placeholderLabel(item, failed);
  return (
    <div
      role="img"
      aria-label={label}
      data-media-state={item?.state ?? 'none'}
      className={cn(
        'flex flex-col items-center justify-center gap-1.5 bg-foreground/5 p-2 text-center text-muted-foreground',
        className,
      )}
    >
      <Icon className="size-5 shrink-0" aria-hidden />
      {showLabel ? <span className="text-xs">{label}</span> : null}
    </div>
  );
}

/**
 * One image or video of a creative. `thumb` is a small still for a list, and
 * `full` is the file itself, with a player for a stored video. A file that is
 * not stored shows a plain placeholder, or the video's still when there is one.
 */
export function CreativeMedia({
  item,
  alt,
  mode = 'thumb',
  className,
}: {
  item: CreativeMediaItem | undefined;
  alt: string;
  mode?: 'thumb' | 'full';
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const full = mode === 'full';
  const fit = full ? 'object-contain' : 'object-cover';

  if (!item || failed) {
    return <MediaPlaceholder item={item} failed={failed} showLabel={full} className={className} />;
  }

  if (item.kind === 'image') {
    if (item.state !== 'stored' || !item.url) {
      return <MediaPlaceholder item={item} showLabel={full} className={className} />;
    }
    return (
      <img
        src={item.url}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn('bg-foreground/5', fit, className)}
      />
    );
  }

  if (full && item.state === 'stored' && item.url) {
    return (
      // The words of the creative are next to the player, so the video has no captions of its own.
      <video
        src={item.url}
        poster={item.posterUrl ?? undefined}
        controls
        preload="metadata"
        playsInline
        aria-label={alt}
        onError={() => setFailed(true)}
        className={cn('bg-black', fit, className)}
      />
    );
  }

  if (!item.posterUrl) return <MediaPlaceholder item={item} showLabel={full} className={className} />;

  const stored = item.state === 'stored';
  return (
    <div className={cn('relative overflow-hidden bg-foreground/5', className)}>
      <img
        src={item.posterUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={cn('size-full', fit)}
      />
      <span
        className={cn(
          'absolute bottom-1 left-1 inline-flex items-center gap-1 rounded-md bg-black/70 text-white',
          full ? 'px-2 py-1 text-xs' : 'p-1',
        )}
      >
        {stored ? <Play className="size-3" aria-hidden /> : <VideoOff className="size-3" aria-hidden />}
        {full ? <span>{stored ? 'Video' : placeholderLabel(item, false)}</span> : null}
        {full ? null : <span className="sr-only">{stored ? 'Video' : placeholderLabel(item, false)}</span>}
      </span>
    </div>
  );
}

const AVAILABILITY: Partial<Record<ProductState, { label: string; variant: BadgeVariant }>> = {
  available: { label: 'In stock', variant: 'success' },
  out_of_stock: { label: 'Out of stock', variant: 'warning' },
  removed: { label: 'Removed from store', variant: 'destructive' },
  unreadable: { label: 'Last check failed', variant: 'outline' },
};

/** Whether a product can be bought, as a badge. Nothing for a product that no check has read. */
export function AvailabilityBadge({ state }: { state: ProductState }) {
  const shown = AVAILABILITY[state];
  return shown ? <Badge variant={shown.variant}>{shown.label}</Badge> : null;
}

/** What the last check of a product found, in words, for every state a product can be in. */
export function productStateWords(state: ProductState): string {
  if (state === 'unknown') return 'Not checked yet';
  if (state === 'not_shopify') return 'Not a Shopify product';
  return AVAILABILITY[state]?.label ?? 'Not known';
}

/** The state of a product as a badge that always says something, also for a product no check has read. */
export function ProductStateBadge({ state }: { state: ProductState }) {
  return <Badge variant={AVAILABILITY[state]?.variant ?? 'outline'}>{productStateWords(state)}</Badge>;
}

export function Price({ amount, currency, className }: { amount: string; currency: string | null; className?: string }) {
  return <span className={cn('font-mono text-xs tabular-nums', className)}>{formatPrice(amount, currency)}</span>;
}

const LINK_CLASS = 'font-medium text-foreground underline-offset-4 hover:underline';

function ProductLine({ product }: { product: ProductSummary }) {
  const href = safeHref(product.url);
  const name = productLabel(product);
  const priceRange =
    product.lowestPrice !== null && product.highestPrice !== null && product.highestPrice !== product.lowestPrice;
  return (
    <div data-slot="product-line" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <ShoppingBag className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className={LINK_CLASS}>
          {name}
        </a>
      ) : (
        <span className="font-medium">{name}</span>
      )}
      {product.lowestPrice !== null ? (
        <span className="inline-flex items-baseline gap-1.5">
          {priceRange ? <span className="text-xs text-muted-foreground">from</span> : null}
          <Price amount={product.lowestPrice} currency={product.currency} />
          {product.compareAtPrice !== null && product.compareAtPrice !== product.lowestPrice ? (
            <s className="font-mono text-xs text-muted-foreground tabular-nums">
              <span className="sr-only">was </span>
              {formatPrice(product.compareAtPrice, product.currency)}
            </s>
          ) : null}
        </span>
      ) : null}
      <AvailabilityBadge state={product.state} />
    </div>
  );
}

function OtherLink({ link }: { link: CreativeLink }) {
  const href = safeHref(link.url);
  if (!href) return null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <a href={href} target="_blank" rel="noreferrer" className="truncate text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
        {link.kind === 'other_store' ? hostOf(link.url) : `${hostOf(link.url)}${new URL(href).pathname}`}
      </a>
    </div>
  );
}

export function CreativeLinks({ creative, className }: { creative: CreativeSummary; className?: string }) {
  if (creative.links.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {creative.links.map((link) =>
        // A product that no check has read has no name, no price and no availability, so it shows as its address.
        link.product && link.product.name !== null ? (
          <ProductLine key={link.url} product={link.product} />
        ) : (
          <OtherLink key={link.url} link={link} />
        ),
      )}
    </div>
  );
}

/** When a creative started and how long it has run, or ran, in one line. */
export function runSummary(creative: CreativeSummary, now: number): string {
  if (creative.startedAt === null) {
    return creative.state === 'stopped' && creative.stoppedAt !== null
      ? `Stopped ${formatDate(creative.stoppedAt)}`
      : 'Start date not known';
  }
  const started = `Started ${formatDate(creative.startedAt)}`;
  if (creative.state === 'live') return `${started} · running ${formatSpan(creative.startedAt, now)}`;
  if (creative.stoppedAt === null) return `${started} · stopped`;
  return `${started} · stopped ${formatDate(creative.stoppedAt)} · ran ${formatSpan(creative.startedAt, creative.stoppedAt)}`;
}

export function CreativeStateBadge({ creative }: { creative: Pick<CreativeSummary, 'state'> }) {
  return creative.state === 'live' ? <Badge variant="success">Live</Badge> : <Badge variant="secondary">Stopped</Badge>;
}

export function CreativeCard({
  creative,
  versions,
  now,
  onOpen,
}: {
  creative: CreativeSummary;
  /**
   * How many versions the card stands for, when it stands for a group of
   * them. Without it the card says what the library reports for the ad.
   */
  versions?: number;
  now: number;
  onOpen: (creative: CreativeSummary) => void;
}) {
  const name = creativeName(creative);
  const versionCount = versions ?? creative.versionCount;
  return (
    <article
      data-slot="creative-card"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-sm shadow-sm"
    >
      <button
        type="button"
        onClick={() => onOpen(creative)}
        aria-label={`View ad: ${name}`}
        className="group/open block cursor-pointer text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <CreativeMedia
          item={creative.media[0]}
          alt={`Ad image: ${name}`}
          className="aspect-square w-full transition-opacity group-hover/open:opacity-90"
        />
      </button>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 leading-snug font-semibold">{creative.title ?? 'Ad with no title'}</h3>
          <CreativeStateBadge creative={creative} />
        </div>
        {creative.text ? <p className="line-clamp-3 text-muted-foreground">{creative.text}</p> : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-xs text-muted-foreground">{runSummary(creative, now)}</p>
          {versionCount !== null && versionCount > 1 ? (
            <Badge variant="outline">{countOf(versionCount, 'version')}</Badge>
          ) : null}
        </div>
        <CreativeLinks creative={creative} className="mt-auto border-t border-border pt-2" />
      </div>
    </article>
  );
}

export function CreativeThumbButton({
  creative,
  onOpen,
  className,
}: {
  creative: CreativeSummary;
  onOpen: (creative: CreativeSummary) => void;
  className?: string;
}) {
  const name = creativeName(creative);
  return (
    <button
      type="button"
      onClick={() => onOpen(creative)}
      aria-label={`View ad: ${name}`}
      title={name}
      className={cn(
        'shrink-0 cursor-pointer overflow-hidden rounded-md border border-border outline-none transition-opacity hover:opacity-85 focus-visible:ring-3 focus-visible:ring-ring/50',
        className,
      )}
    >
      <CreativeMedia item={creative.media[0]} alt={`Ad image: ${name}`} className="size-full" />
    </button>
  );
}
