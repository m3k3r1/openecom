// The settings of the workspace, as a list of sections. Each section is a
// component of its own that gets the settings and the app state. A part of
// the app that has settings adds its section to `SECTIONS` below.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ComponentType, type FormEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { dataSourceName, dataSourceUrl } from '../../shared/name';
import type { AppStateResponse, CreditState, KeySavedResponse, SettingsResponse } from '../../shared/types';
import { EmptyState, ErrorState } from '../components/empty-state';
import { PageFrame, PageHeader, SectionHeader } from '../components/page-header';
import { ThemeChoice } from '../components/theme-choice';
import { Badge, type BadgeVariant } from '../components/ui/badge';
import { Button, buttonVariants } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { FieldError, Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Skeleton } from '../components/ui/skeleton';
import { problemMessage } from '../lib/api';
import { formatCredits } from '../lib/format';
import {
  accountChanged,
  appStateQuery,
  changeSettings,
  removeKey,
  saveKey,
  settingsQuery,
  usageQuery,
} from '../lib/queries';

/** What a section of the settings page gets. */
export interface SettingsSectionProps {
  settings: SettingsResponse;
  appState: AppStateResponse;
}

function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <div className="text-sm">{label}</div>
        {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children ? <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

function timeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    // An old browser has no list. The stored zone is then the only choice.
  }
  return zones.includes(current) ? zones : [current, ...zones];
}

function WorkspaceSection({ settings }: SettingsSectionProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(settings.workspace.name);
  const [timeZone, setTimeZone] = useState(settings.workspace.timeZone);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const nameId = useId();
  const zoneId = useId();
  const zones = useMemo(() => timeZones(settings.workspace.timeZone), [settings.workspace.timeZone]);

  const changed = name.trim() !== settings.workspace.name || timeZone !== settings.workspace.timeZone;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setProblem(null);
    setSaved(false);
    try {
      const next = await changeSettings({ name: name.trim(), timeZone });
      queryClient.setQueryData(settingsQuery.queryKey, next);
      await queryClient.invalidateQueries({ queryKey: appStateQuery.queryKey });
      setSaved(true);
    } catch (error) {
      setProblem(problemMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="space-y-3" data-slot="settings-workspace">
      <SectionHeader title="Workspace" />
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Row label={<Label htmlFor={nameId}>Name</Label>} hint="Shown in the sidebar and in digests.">
          <Input
            id={nameId}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
            maxLength={200}
            className="w-64 max-w-full"
          />
        </Row>
        <Row label={<Label htmlFor={zoneId}>Time zone</Label>} hint="Digests go out in the morning of this time zone.">
          <Select
            value={timeZone}
            onValueChange={(value) => {
              setTimeZone(value);
              setSaved(false);
            }}
          >
            <SelectTrigger id={zoneId} className="w-64 max-w-full">
              <SelectValue>{timeZone}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {zones.map((zone) => (
                <SelectItem key={zone} value={zone}>
                  {zone}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
        {problem ? <FieldError>{problem}</FieldError> : null}
        <div className="flex items-center justify-end gap-3">
          {saved && !changed ? (
            <span role="status" className="text-sm text-muted-foreground">
              Saved
            </span>
          ) : null}
          <Button type="submit" variant="outline" pending={pending} disabled={!changed || name.trim() === ''}>
            Save workspace
          </Button>
        </div>
      </form>
    </section>
  );
}

const KEY_STATES: Record<CreditState, { label: string; variant: BadgeVariant }> = {
  ok: { label: 'Working', variant: 'success' },
  key_refused: { label: 'Refused', variant: 'destructive' },
  out_of_credits: { label: 'Out of credits', variant: 'warning' },
};

function KeySection({ settings, appState }: SettingsSectionProps) {
  const queryClient = useQueryClient();
  const [key, setKey] = useState('');
  const [pending, setPending] = useState<'save' | 'remove' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [savedAccount, setSavedAccount] = useState<KeySavedResponse | null>(null);
  const keyId = useId();
  const problemId = useId();
  const stored = settings.key.stored;

  // The balance comes with the usage figures, which read the account.
  const usage = useQuery({ ...usageQuery, enabled: stored });
  const balance = savedAccount?.balance ?? usage.data?.balance ?? null;

  if (appState.mode === 'hosted') {
    return (
      <section className="space-y-3" data-slot="settings-key">
        <SectionHeader title="Data source" />
        <Row
          label={`${dataSourceName} API key`}
          hint={`The hosted version reads from ${dataSourceName} with the server's own key, so there is no key to enter here.`}
        />
      </section>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending('save');
    setProblem(null);
    try {
      const account = await saveKey(key.trim());
      setSavedAccount(account);
      setKey('');
      await accountChanged(queryClient);
    } catch (error) {
      setProblem(problemMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending('remove');
    setProblem(null);
    try {
      await removeKey();
      setSavedAccount(null);
      await accountChanged(queryClient);
    } catch (error) {
      setProblem(problemMessage(error));
    } finally {
      setPending(null);
    }
  }

  const state = KEY_STATES[settings.creditState];
  return (
    <section className="space-y-3" data-slot="settings-key">
      <SectionHeader
        title="Data source"
        hint={`The ads and the product data come from ${dataSourceName}. Every refresh uses credits of the key's account.`}
      />
      <div className="space-y-4">
        {stored ? (
          <Row
            label={`${dataSourceName} API key`}
            hint={
              balance === null ? 'The balance could not be read right now.' : `Balance: ${formatCredits(balance)}.`
            }
          >
            <span data-slot="key-mask" className="font-mono text-sm text-muted-foreground">
              {settings.key.mask}
            </span>
            <Badge variant={state.variant}>{state.label}</Badge>
            <Button variant="outline" size="sm" pending={pending === 'remove'} onClick={() => void remove()}>
              Remove key
            </Button>
          </Row>
        ) : null}

        <form onSubmit={submit} noValidate>
          <Row
            label={<Label htmlFor={keyId}>{stored ? 'Replace the key' : `${dataSourceName} API key`}</Label>}
            hint={
              <>
                The key is checked with {dataSourceName} before it is saved, stored encrypted, and never shown again.{' '}
                <a href={dataSourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-3 hover:text-foreground">
                  Get a key at {new URL(dataSourceUrl).hostname}
                </a>
              </>
            }
          >
            <Input
              id={keyId}
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="Paste the key"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? problemId : undefined}
              className="w-64 max-w-full font-mono"
            />
            <Button type="submit" pending={pending === 'save'} disabled={key.trim() === ''}>
              Save key
            </Button>
          </Row>
        </form>
        {problem ? <FieldError id={problemId}>{problem}</FieldError> : null}
      </div>
    </section>
  );
}

function MailSection({ settings }: SettingsSectionProps) {
  return (
    <section className="space-y-3" data-slot="settings-mail">
      <SectionHeader title="Mail" />
      <Row
        label="Mail server"
        hint={
          settings.mailConfigured
            ? 'The server can send mail, so digests and password reset links go out by email.'
            : 'The server has no mail server, so it sends no digest by email, and a password is reset with a command on the server. Set the SMTP settings on the server to switch mail on.'
        }
      >
        {settings.mailConfigured ? <Badge variant="success">Set up</Badge> : <Badge variant="outline">Not set up</Badge>}
      </Row>
    </section>
  );
}

function AppearanceSection() {
  return (
    <section className="space-y-3" data-slot="settings-appearance">
      <SectionHeader title="Appearance" />
      <Row label="Theme" hint="System follows the setting of your device.">
        <ThemeChoice />
      </Row>
    </section>
  );
}

/**
 * The sections of the page, in the order they show. A part of the app that
 * has settings of its own, such as the digests or the agent tokens, adds its
 * component here.
 */
const SECTIONS: { id: string; Section: ComponentType<SettingsSectionProps> }[] = [
  { id: 'workspace', Section: WorkspaceSection },
  { id: 'key', Section: KeySection },
  { id: 'mail', Section: MailSection },
];

function LoadingSections() {
  return (
    <div className="space-y-10" aria-hidden>
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ))}
    </div>
  );
}

export function SettingsPage() {
  const appState = useQuery(appStateQuery);
  const signedIn = Boolean(appState.data?.workspace);
  const settings = useQuery({ ...settingsQuery, enabled: signedIn });

  let body: ReactNode;
  if (appState.isPending || (signedIn && settings.isPending)) {
    body = <LoadingSections />;
  } else if (!appState.data || !signedIn) {
    body = (
      <EmptyState
        variant="card"
        title="Sign in to change the settings"
        description="The workspace, the API key and the mail settings belong to an account."
        action={
          <Link to="/sign-in" className={buttonVariants({ variant: 'outline' })}>
            Sign in
          </Link>
        }
      />
    );
  } else if (!settings.data) {
    body = (
      <ErrorState
        title="The settings could not be loaded"
        message={problemMessage(settings.error)}
        onRetry={() => void settings.refetch()}
        isRetrying={settings.isFetching}
      />
    );
  } else {
    const props: SettingsSectionProps = { settings: settings.data, appState: appState.data };
    body = SECTIONS.map(({ id, Section }) => <Section key={id} {...props} />);
  }

  return (
    <PageFrame>
      <PageHeader title="Settings" />
      {/* The rows have a label on the left and a control on the right, so they keep to a width that holds the two together. */}
      <div className="max-w-3xl space-y-10 pt-3">
        {body}
        <AppearanceSection />
      </div>
    </PageFrame>
  );
}
