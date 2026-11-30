// The detail view of one ad, in a dialog: its files at full size, all of its
// text, its dates and where it leads. A stopped ad opens here too, so what it
// showed and said stays readable after it is gone from the library.
//
// Meta's library counts some ads as versions of one ad, and each version is
// an ad of its own with its own id, dates and files. The detail lists the
// stored versions of the ad it shows, and picking one shows that one in the
// same dialog.

import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import type { CreativeSummary, CreativeVersionsResponse } from '../../shared/types';
import { countryName } from '../lib/countries';
import {
  countOf,
  creativeFormatName,
  formatDate,
  formatDateTime,
  formatNumber,
  formatSpan,
  libraryAddress,
  sentenceCase,
} from '../lib/format';
import { creativeVersionsQuery } from '../lib/queries';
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

/** One version in the list: its image or still, its format, when it started, whether it runs and its library id. */
function VersionRow({
  version,
  current,
  onPick,
}: {
  version: CreativeSummary;
  current: boolean;
  onPick: (version: CreativeSummary) => void;
}) {
  const facts = [
    version.format ? creativeFormatName(version.format) : null,
    version.startedAt === null ? 'Start date not known' : `Started ${formatDate(version.startedAt)}`,
  ].filter((fact) => fact !== null);
  return (
    <li>
      <button
        type="button"
        aria-current={current ? 'true' : undefined}
        onClick={() => onPick(version)}
        className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border p-2 text-left outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:border-ring aria-[current=true]:bg-foreground/5"
      >
        <CreativeMedia
          item={version.media[0]}
          alt={`Ad image: ${creativeName(version)}`}
          className="size-12 shrink-0 rounded-md border border-border"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm">{facts.join(' · ')}</span>
          <span className="font-mono text-xs break-all text-muted-foreground">{version.libraryId}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <CreativeStateBadge creative={version} />
          {current ? <span className="text-xs text-muted-foreground">Shown above</span> : null}
        </span>
      </button>
    </li>
  );
}

/**
 * The versions of the ad: the stored ads of its group, in the order they
 * started, with what the library reports beyond them. Nothing for an ad that
 * is alone in its group and reported as one.
 */
function Versions({
  group,
  shownId,
  onPick,
}: {
  group: CreativeVersionsResponse;
  /** The id of the version the detail shows now. */
  shownId: string;
  onPick: (version: CreativeSummary) => void;
}) {
  const titleId = useId();
  const { members, storedMembers, versionCount } = group;
  if (storedMembers <= 1 && versionCount <= 1) return null;

  const unstored = versionCount - storedMembers;
  return (
    <section
      data-slot="creative-versions"
      aria-labelledby={titleId}
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 id={titleId} className="text-sm font-medium">
          Versions
        </h3>
        {storedMembers > 1 ? (
          <span className="text-xs text-muted-foreground">
            {countOf(storedMembers, 'ad')} that the Ad Library counts as versions of one ad
          </span>
        ) : null}
      </div>
      {storedMembers <= 1 ? (
        <p className="text-sm text-muted-foreground">
          The Ad Library reports {countOf(versionCount, 'version')} of this ad. Only this one is stored here.
        </p>
      ) : (
        <>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {members.map((version) => (
              <VersionRow key={version.id} version={version} current={version.id === shownId} onPick={onPick} />
            ))}
          </ul>
          {storedMembers > members.length ? (
            <p className="text-xs text-muted-foreground">
              The first {formatNumber(members.length)} of {formatNumber(storedMembers)} stored versions are shown.
            </p>
          ) : null}
          {unstored > 0 ? (
            <p className="text-xs text-muted-foreground">
              The Ad Library reports {countOf(unstored, 'more version')} {unstored === 1 ? 'that is' : 'that are'} not
              stored here.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The versions of an ad that has a group, read from the server for the ad the detail was opened with. */
function StoredVersions({
  competitorId,
  openedId,
  shownId,
  onPick,
}: {
  competitorId: string;
  openedId: string;
  shownId: string;
  onPick: (version: CreativeSummary) => void;
}) {
  // The group is the same for every member, so picking another version reads nothing again.
  const versions = useQuery(creativeVersionsQuery(competitorId, openedId));
  return versions.data ? <Versions group={versions.data} shownId={shownId} onPick={onPick} /> : null;
}

/** The detail of the ad it was opened with, or of the version of it that was picked since. */
function Opened({ competitorId, creative, now }: { competitorId: string; creative: CreativeSummary; now: number }) {
  const [picked, setPicked] = useState<CreativeSummary | null>(null);
  const shown = picked ?? creative;
  return (
    <>
      <Details creative={shown} now={now} />
      {creative.versionGroupId === null ? (
        // An ad with no group is alone in it, so there is nothing to read.
        <Versions
          group={{ members: [creative], storedMembers: 1, versionCount: creative.versionCount ?? 1 }}
          shownId={shown.id}
          onPick={setPicked}
        />
      ) : (
        <StoredVersions competitorId={competitorId} openedId={creative.id} shownId={shown.id} onPick={setPicked} />
      )}
    </>
  );
}

/**
 * Shows the creative in a dialog while one is given, and nothing while it is
 * null. `competitorId` is the competitor the creative is of.
 */
export function CreativeDetailDialog({
  competitorId,
  creative,
  now,
  onClose,
}: {
  competitorId: string;
  creative: CreativeSummary | null;
  now: number;
  onClose: () => void;
}) {
  return (
    <Dialog open={creative !== null} onOpenChange={(open) => !open && onClose()}>
      {creative ? (
        <DialogContent className="sm:max-w-3xl">
          {/* A new key starts from the ad that was opened, and not from a version picked in the one before. */}
          <Opened key={creative.id} competitorId={competitorId} creative={creative} now={now} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
