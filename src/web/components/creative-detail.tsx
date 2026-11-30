// The detail view of one ad, in a dialog: its files at full size, all of its
// text, its dates and where it leads. A stopped ad opens here too, so what it
// showed and said stays readable after it is gone from the library.

import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CreativeSummary } from '../../shared/types';
import { countryName } from '../lib/countries';
import {
  creativeFormatName,
  formatDate,
  formatDateTime,
  formatNumber,
  formatSpan,
  libraryAddress,
  sentenceCase,
} from '../lib/format';
import { CreativeLinks, CreativeMedia, CreativeStateBadge, creativeName } from './creative-card';
import { Badge } from './ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

function platformName(platform: string): string {
  return sentenceCase(platform.toLowerCase().replace(/_/g, ' '));
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-sm">{children}</dd>
    </div>
  );
}

function stopNote(creative: CreativeSummary): string {
  if (creative.stoppedSource === 'observed') return 'A refresh found it stopped';
  if (creative.stoppedSource === 'library') return 'The end date comes from the Ad Library';
  return '';
}

function Details({ creative, now }: { creative: CreativeSummary; now: number }) {
  const name = creativeName(creative);
  const ranUntil = creative.state === 'live' ? now : creative.stoppedAt;
  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <DialogTitle className="leading-snug">{creative.title ?? 'Ad with no title'}</DialogTitle>
          <CreativeStateBadge creative={creative} />
          {creative.isBaseline ? <Badge variant="outline">Loaded when added</Badge> : null}
        </div>
        <DialogDescription>
          {creative.state === 'live'
            ? 'This ad is running now.'
            : 'This ad has stopped. Its image and text are kept here.'}
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          {creative.media.length === 0 ? (
            <CreativeMedia item={undefined} alt="" mode="full" className="aspect-square w-full rounded-lg" />
          ) : (
            creative.media.map((item, index) => (
              <CreativeMedia
                key={`${item.kind}-${item.url ?? item.posterUrl ?? index}`}
                item={item}
                alt={`Ad ${item.kind}: ${name}`}
                mode="full"
                className="aspect-square w-full rounded-lg border border-border"
              />
            ))
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {creative.text ? (
            <p data-slot="creative-text" className="text-sm whitespace-pre-wrap">
              {creative.text}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">This ad has no text.</p>
          )}
          {creative.description ? <p className="text-sm text-muted-foreground">{creative.description}</p> : null}

          <div className="flex flex-wrap gap-1.5">
            {creative.callToAction ? <Badge variant="soft">{creative.callToAction}</Badge> : null}
            {creative.platforms.map((platform) => (
              <Badge key={platform} variant="outline">
                {platformName(platform)}
              </Badge>
            ))}
          </div>

          <dl className="flex flex-col gap-1.5 border-t border-border pt-3">
            {/* The library dates a start and an end by the day. Only a stop that a refresh found has a time. */}
            <Fact label="Started">{creative.startedAt === null ? 'Not known' : formatDate(creative.startedAt)}</Fact>
            {creative.state === 'stopped' ? (
              <Fact label="Stopped">
                {creative.stoppedAt === null
                  ? 'Date not known'
                  : creative.stoppedSource === 'observed'
                    ? formatDateTime(creative.stoppedAt)
                    : formatDate(creative.stoppedAt)}
                {stopNote(creative) ? (
                  <span className="block text-xs text-muted-foreground">{stopNote(creative)}</span>
                ) : null}
              </Fact>
            ) : null}
            {creative.startedAt !== null && ranUntil !== null ? (
              <Fact label={creative.state === 'live' ? 'Running for' : 'Ran for'}>
                {formatSpan(creative.startedAt, ranUntil)}
              </Fact>
            ) : null}
            <Fact label="Last seen running">{formatDateTime(creative.lastSeenAt)}</Fact>
            {/* The library groups ads that show the same thing. One ad alone is no group worth a line. */}
            {creative.versionCount !== null && creative.versionCount > 1 ? (
              <Fact label="Versions">{formatNumber(creative.versionCount)}</Fact>
            ) : null}
            {creative.format ? <Fact label="Format">{creativeFormatName(creative.format)}</Fact> : null}
            {creative.reachedCountries.length > 0 ? (
              <Fact label="Shown in">{creative.reachedCountries.map(countryName).join(', ')}</Fact>
            ) : null}
            <Fact label="Ad Library ID">
              <span className="font-mono text-xs break-all">{creative.libraryId}</span>
              <a
                href={libraryAddress(creative.libraryId)}
                target="_blank"
                rel="noreferrer noopener"
                className="mt-0.5 flex items-center justify-end gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                View in the Ad Library
                <ExternalLink className="size-3 shrink-0" aria-hidden />
              </a>
            </Fact>
          </dl>

          {creative.links.length > 0 ? (
            <div className="flex flex-col gap-1.5 border-t border-border pt-3">
              <h3 className="text-xs text-muted-foreground">Where it leads</h3>
              <CreativeLinks creative={creative} />
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** Shows the creative in a dialog while one is given, and nothing while it is null. */
export function CreativeDetailDialog({
  creative,
  now,
  onClose,
}: {
  creative: CreativeSummary | null;
  now: number;
  onClose: () => void;
}) {
  return (
    <Dialog open={creative !== null} onOpenChange={(open) => !open && onClose()}>
      {creative ? (
        <DialogContent className="sm:max-w-3xl">
          <Details creative={creative} now={now} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
