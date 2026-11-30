// What Meta's library says about the page behind a competitor's ads, as one
// compact block on the competitor's page. The about text, the name of the
// owner and the Instagram name were written by the party behind the page, so
// each is shown as plain text. The one link built here leads to the Instagram
// profile, and only for a name that Instagram could have given.

import { BadgeCheck } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import type { PageDetails } from '../../shared/types';
import { countryName } from '../lib/countries';
import { formatCompact, formatDate, formatNumber, instagramProfileAddress } from '../lib/format';
import { Badge } from './ui/badge';

// The block names this many of the countries a page is managed from, and counts the rest.
const COUNTRIES_NAMED = 3;

/** The mark of an account that Meta has verified. It says so in words too, for a reader who does not see it. */
function VerifiedMark() {
  return (
    <>
      <BadgeCheck className="size-3.5 shrink-0 text-info" aria-hidden />
      <span className="sr-only">Verified</span>
    </>
  );
}

function Item({ label, mark, children }: { label: string; mark?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        {mark}
      </dt>
      <dd className="mt-0.5 text-sm break-words">{children}</dd>
    </div>
  );
}

/** A country as the library gave it: a two-letter code is written as its name, and a name stays as it came. */
function managedCountry(country: string): string {
  return /^[A-Z]{2}$/.test(country) ? countryName(country) : country;
}

/** The countries with the most people first, each with its number of people. */
function managedFromText(managedFrom: PageDetails['managedFrom']): string {
  const byPeople = [...managedFrom].sort((a, b) => b.people - a.people);
  const named = byPeople
    .slice(0, COUNTRIES_NAMED)
    .map((entry) => `${managedCountry(entry.country)} (${formatNumber(entry.people)})`);
  const rest = byPeople.length - named.length;
  return rest > 0 ? `${named.join(', ')} and ${rest} more` : named.join(', ');
}

function InstagramItem({ details }: { details: PageDetails }) {
  const { instagramName: name, instagramFollowers: followers } = details;
  if (name === null && followers === null) return null;
  const href = name === null ? null : instagramProfileAddress(name);
  return (
    <Item label="Instagram" mark={name !== null && details.instagramVerified ? <VerifiedMark /> : null}>
      {name === null ? null : href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="font-medium break-all text-foreground underline-offset-4 hover:underline"
        >
          @{name}
        </a>
      ) : (
        <span className="break-all">@{name}</span>
      )}
      {followers === null ? null : (
        <span className="block text-xs text-muted-foreground">{formatCompact(followers)} followers</span>
      )}
    </Item>
  );
}

/** The block, or nothing for a page the library said nothing about. */
export function PageDetailsBlock({ details }: { details: PageDetails }) {
  const titleId = useId();
  const items = [
    details.likes === null ? null : (
      <Item key="likes" label="Page likes">
        {formatCompact(details.likes)}
      </Item>
    ),
    details.instagramName === null && details.instagramFollowers === null ? null : (
      <InstagramItem key="instagram" details={details} />
    ),
    details.category === null ? null : (
      <Item key="category" label="Category">
        {details.category}
      </Item>
    ),
    details.confirmedOwner === null ? null : (
      <Item key="owner" label="Confirmed owner">
        {details.confirmedOwner}
      </Item>
    ),
    details.createdAt === null ? null : (
      <Item key="created" label="Created">
        {formatDate(details.createdAt)}
      </Item>
    ),
    details.managedFrom.length === 0 ? null : (
      <Item key="managed" label="Managed from">
        {managedFromText(details.managedFrom)}
      </Item>
    ),
  ].filter((item) => item !== null);

  if (items.length === 0 && details.about === null && !details.pageVerified) return null;

  return (
    <section
      data-slot="page-details"
      aria-labelledby={titleId}
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={titleId} className="text-sm font-medium text-muted-foreground">
            Advertiser
          </h2>
          {details.pageVerified ? (
            <Badge variant="info">
              <BadgeCheck aria-hidden />
              Verified page
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">As the Ad Library showed it on {formatDate(details.readAt)}</p>
      </div>
      {details.about ? <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{details.about}</p> : null}
      {items.length > 0 ? (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-3 xl:grid-cols-6">{items}</dl>
      ) : null}
    </section>
  );
}
