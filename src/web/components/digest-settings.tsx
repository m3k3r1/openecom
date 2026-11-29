// The digest settings, as a section of the settings page: how often a digest
// goes out, at which hour, and to which of the two channels, email and Slack.
//
// The Slack webhook address is a secret. The server never sends it back, so a
// stored one shows as a mask with a way to replace it, and the address is
// sent only when the user entered a new one.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import type { DigestChannelDelivery, DigestFailureKind, DigestSettingsResponse } from '../../shared/types';
import { problemInWords, problemMessage } from '../lib/api';
import { cn } from '../lib/cn';
import { formatRelative } from '../lib/format';
import { changeDigestSettings, type DigestChangeInput, digestSettingsQuery } from '../lib/queries';
import type { SettingsSectionProps } from '../pages/settings';
import { ErrorState } from './empty-state';
import { SectionHeader } from './page-header';
import { SettingRow } from './setting-row';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FieldError, Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';

type Channel = 'email' | 'slack';
type Frequency = DigestSettingsResponse['frequency'];

// Why a delivery failed, in words. The server keeps the kind and nothing the other side answered.
const FAILURE_WORDS: Record<Exclude<DigestFailureKind, 'address_unreadable'>, Record<Channel, string>> = {
  refused: { email: 'the mail server refused the message', slack: 'the address refused the message' },
  rate_limited: { email: 'the mail server asked to slow down', slack: 'Slack asked to slow down' },
  unreachable: { email: 'the mail server could not be reached', slack: 'the address could not be reached' },
  timeout: { email: 'no answer came in time', slack: 'no answer came in time' },
};

/** The last delivery of a channel in one sentence, such as "Sent 2 hours ago". */
export function deliverySentence(channel: Channel, delivery: DigestChannelDelivery | null, now: number): string {
  if (delivery === null) return 'No digest sent yet';
  if (delivery.state === 'sent') return `Sent ${formatRelative(delivery.sentAt ?? delivery.attemptedAt, now)}`;
  // The stored address cannot be read any more, so no later try can work until it is entered again.
  if (delivery.failureKind === 'address_unreadable') return 'Enter the Slack address again';
  if (delivery.failureKind === null) return 'Delivery failed';
  return `Delivery failed: ${FAILURE_WORDS[delivery.failureKind][channel]}`;
}

function LastDelivery({ channel, delivery }: { channel: Channel; delivery: DigestChannelDelivery | null }) {
  const now = Date.now();
  const failed = delivery?.state === 'failed';
  return (
    <p data-slot="last-delivery" data-delivery={delivery?.state ?? 'none'} className="mt-1 text-xs">
      <span className={cn(failed ? 'font-medium text-destructive' : 'text-muted-foreground')}>
        {deliverySentence(channel, delivery, now)}
      </span>
      {failed ? (
        <span className="text-muted-foreground"> · last tried {formatRelative(delivery.attemptedAt, now)}</span>
      ) : null}
    </p>
  );
}

const FREQUENCIES: { value: Frequency; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

// The server counts the days from 1 for Monday to 7 for Sunday.
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

// The words the form has for each field of a save, for a refusal that names one.
const FIELD_LABELS: Record<string, string> = {
  frequency: 'The frequency',
  sendHour: 'The send hour',
  weekday: 'The day',
  emailEnabled: 'The email switch',
  emailAddress: 'The email address',
  slackEnabled: 'The Slack switch',
  slackWebhook: 'The Slack address',
};

const SLACK_ADDRESS_START = 'https://hooks.slack.com/services/';

function DigestForm({ settings }: { settings: DigestSettingsResponse }) {
  const queryClient = useQueryClient();
  const [frequency, setFrequency] = useState<Frequency>(settings.frequency);
  const [sendHour, setSendHour] = useState(settings.sendHour);
  const [weekday, setWeekday] = useState(settings.weekday);
  const [emailEnabled, setEmailEnabled] = useState(settings.email.enabled);
  const [emailAddress, setEmailAddress] = useState(settings.email.address ?? '');
  const [slackEnabled, setSlackEnabled] = useState(settings.slack.enabled);
  const [webhook, setWebhook] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ field: string | null; message: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const frequencyId = useId();
  const hourId = useId();
  const weekdayId = useId();
  const emailSwitchId = useId();
  const emailId = useId();
  const slackSwitchId = useId();
  const webhookId = useId();
  const problemId = useId();

  const { mailConfigured } = settings;
  const webhookStored = settings.slack.webhook.stored;
  const enteringWebhook = !webhookStored || replacing;

  const changed =
    frequency !== settings.frequency ||
    sendHour !== settings.sendHour ||
    weekday !== settings.weekday ||
    slackEnabled !== settings.slack.enabled ||
    webhook.trim() !== '' ||
    (mailConfigured &&
      (emailEnabled !== settings.email.enabled || emailAddress.trim() !== (settings.email.address ?? '')));

  function edited<Value>(set: (value: Value) => void) {
    return (value: Value) => {
      set(value);
      setSaved(false);
    };
  }

  const invalid = (field: string) => (problem?.field === field ? true : undefined);
  const describedBy = (field: string) => (problem?.field === field ? problemId : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);

    // An empty address would remove the stored one and switch the channel off without a word.
    if (mailConfigured && emailEnabled && emailAddress.trim() === '') {
      setProblem({ field: 'emailAddress', message: 'Give an email address to send the digest to.' });
      return;
    }

    const changes: DigestChangeInput = { frequency, sendHour, weekday, slackEnabled };
    // With no mail server the email channel cannot be changed here, so it is left as it is stored.
    if (mailConfigured) {
      changes.emailEnabled = emailEnabled;
      changes.emailAddress = emailAddress.trim();
    }
    if (webhook.trim() !== '') changes.slackWebhook = webhook.trim();

    setPending(true);
    setProblem(null);
    try {
      const next = await changeDigestSettings(changes);
      queryClient.setQueryData(digestSettingsQuery.queryKey, next);
      setFrequency(next.frequency);
      setSendHour(next.sendHour);
      setWeekday(next.weekday);
      setEmailEnabled(next.email.enabled);
      setEmailAddress(next.email.address ?? '');
      setSlackEnabled(next.slack.enabled);
      // The address is stored now and shows as its mask. What was typed is dropped.
      setWebhook('');
      setReplacing(false);
      setSaved(true);
    } catch (error) {
      setProblem(problemInWords(error, FIELD_LABELS));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label="Digests" className="space-y-4" noValidate>
      <SettingRow
        label={<Label htmlFor={frequencyId}>Frequency</Label>}
        hint="A digest lists what your competitors changed since the last one. Nothing is sent when nothing changed."
      >
        <Select value={frequency} onValueChange={edited((value: string) => setFrequency(value as Frequency))}>
          <SelectTrigger
            id={frequencyId}
            aria-invalid={invalid('frequency')}
            aria-describedby={describedBy('frequency')}
            className="w-64 max-w-full"
          >
            <SelectValue>{FREQUENCIES.find((choice) => choice.value === frequency)?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {FREQUENCIES.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>

      {frequency === 'weekly' ? (
        <SettingRow label={<Label htmlFor={weekdayId}>Day</Label>} hint="The day of the week a weekly digest goes out.">
          <Select value={String(weekday)} onValueChange={edited((value: string) => setWeekday(Number(value)))}>
            <SelectTrigger
              id={weekdayId}
              aria-invalid={invalid('weekday')}
              aria-describedby={describedBy('weekday')}
              className="w-64 max-w-full"
            >
              <SelectValue>{WEEKDAYS[weekday - 1]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WEEKDAYS.map((day, index) => (
                <SelectItem key={day} value={String(index + 1)}>
                  {day}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      ) : null}

      <SettingRow
        label={<Label htmlFor={hourId}>Send hour</Label>}
        hint={
          <>
            In the time zone of the workspace, <span data-slot="digest-time-zone">{settings.timeZone}</span>.
          </>
        }
      >
        <Select value={String(sendHour)} onValueChange={edited((value: string) => setSendHour(Number(value)))}>
          <SelectTrigger
            id={hourId}
            aria-invalid={invalid('sendHour')}
            aria-describedby={describedBy('sendHour')}
            className="w-64 max-w-full"
          >
            <SelectValue>{hourLabel(sendHour)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {HOURS.map((hour) => (
              <SelectItem key={hour} value={String(hour)}>
                {hourLabel(hour)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>

      <SettingRow
        label={<Label htmlFor={emailSwitchId}>Email</Label>}
        hint={
          <>
            <p data-slot="digest-mail-note">
              {mailConfigured
                ? 'Sends the digest to one email address.'
                : "The server's mail settings are not set, so no digest can go out by email."}
            </p>
            <LastDelivery channel="email" delivery={settings.email.lastDelivery} />
          </>
        }
      >
        <Switch
          id={emailSwitchId}
          checked={emailEnabled}
          disabled={!mailConfigured}
          onCheckedChange={edited(setEmailEnabled)}
        />
      </SettingRow>
      {mailConfigured ? (
        <SettingRow label={<Label htmlFor={emailId}>Email address</Label>}>
          <Input
            id={emailId}
            type="email"
            value={emailAddress}
            onChange={(event) => edited(setEmailAddress)(event.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            maxLength={254}
            aria-invalid={invalid('emailAddress')}
            aria-describedby={describedBy('emailAddress')}
            className="w-64 max-w-full"
          />
        </SettingRow>
      ) : null}

      <SettingRow
        label={<Label htmlFor={slackSwitchId}>Slack</Label>}
        hint={
          <>
            <p>Posts the digest to a channel through an incoming webhook.</p>
            <LastDelivery channel="slack" delivery={settings.slack.lastDelivery} />
          </>
        }
      >
        <Switch id={slackSwitchId} checked={slackEnabled} onCheckedChange={edited(setSlackEnabled)} />
      </SettingRow>
      <SettingRow
        label={enteringWebhook ? <Label htmlFor={webhookId}>Slack webhook address</Label> : 'Slack webhook address'}
        hint={
          enteringWebhook
            ? `It starts with ${SLACK_ADDRESS_START}. It is stored encrypted and never shown again.`
            : 'Stored encrypted. Only its last characters show.'
        }
      >
        {enteringWebhook ? (
          <>
            <Input
              id={webhookId}
              value={webhook}
              onChange={(event) => edited(setWebhook)(event.target.value)}
              placeholder={`${SLACK_ADDRESS_START}...`}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="url"
              maxLength={500}
              aria-invalid={invalid('slackWebhook')}
              aria-describedby={describedBy('slackWebhook')}
              className="w-64 max-w-full font-mono"
            />
            {webhookStored ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setWebhook('');
                  setReplacing(false);
                }}
              >
                Keep the stored one
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span data-slot="webhook-mask" className="font-mono text-sm text-muted-foreground">
              {settings.slack.webhook.mask}
            </span>
            <Button variant="outline" size="sm" onClick={() => setReplacing(true)}>
              Replace
            </Button>
          </>
        )}
      </SettingRow>

      {problem ? <FieldError id={problemId}>{problem.message}</FieldError> : null}
      <div className="flex items-center justify-end gap-3">
        {saved && !changed ? (
          <span role="status" className="text-sm text-muted-foreground">
            Saved
          </span>
        ) : null}
        <Button type="submit" variant="outline" pending={pending} disabled={!changed}>
          Save digests
        </Button>
      </div>
    </form>
  );
}

/** The section of the settings page for the digests. */
export function DigestSettingsSection(_: SettingsSectionProps) {
  const digest = useQuery(digestSettingsQuery);
  return (
    <section className="space-y-3" data-slot="settings-digest">
      <SectionHeader title="Digests" />
      {digest.data ? (
        <DigestForm settings={digest.data} />
      ) : digest.isPending ? (
        <div className="space-y-3" aria-hidden>
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : (
        <ErrorState
          variant="inline"
          message={`The digest settings could not be loaded. ${problemMessage(digest.error)}`}
          onRetry={() => void digest.refetch()}
          isRetrying={digest.isFetching}
        />
      )}
    </section>
  );
}
