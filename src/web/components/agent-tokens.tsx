// The agent tokens, as a section of the settings page: where an AI agent
// connects, the tokens that let one in, and the dialog that makes a token.
//
// The secret of a token comes back once, in the answer that makes it. The
// dialog shows it then and holds it nowhere else, so it is gone when the
// dialog closes.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Plus, TriangleAlert } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { dataSourceName } from '../../shared/name';
import type { AgentTokenCreatedResponse, AgentTokenSummary } from '../../shared/types';
import { problemInWords, problemMessage } from '../lib/api';
import { formatCredits, formatDate, formatNumber, formatRelative } from '../lib/format';
import { agentTokensQuery, createAgentToken, revokeAgentToken } from '../lib/queries';
import type { SettingsSectionProps } from '../pages/settings';
import { EmptyState, ErrorState } from './empty-state';
import { SectionHeader } from './page-header';
import { SettingRow } from './setting-row';
import { Alert, AlertDescription } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { FieldError, FieldHint, Label } from './ui/label';
import { Skeleton } from './ui/skeleton';
import { Switch } from './ui/switch';
import { Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from './ui/table';

// The limits of the server for a new token.
const MAX_NAME_CHARACTERS = 100;
const MAX_DAILY_CREDIT_LIMIT = 1_000_000;

// The words the form has for each field of a new token, for a refusal that names one.
const FIELD_LABELS: Record<string, string> = {
  name: 'The name',
  maySpend: 'The spending switch',
  dailyCreditLimit: 'The daily credit limit',
};

/** The daily limit a form holds as text, as a whole number of credits the server takes, or null. */
export function dailyLimitOf(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const limit = Number(text.trim());
  return limit >= 1 && limit <= MAX_DAILY_CREDIT_LIMIT ? limit : null;
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function SecretOnce({ created, onDone }: { created: AgentTokenCreatedResponse; onDone: () => void }) {
  const [copied, setCopied] = useState<'no' | 'yes' | 'by_hand'>('no');
  const field = useRef<HTMLInputElement>(null);
  const secretId = useId();
  const noteId = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(created.secret);
      setCopied('yes');
    } catch {
      // A page that is not served over HTTPS cannot write to the clipboard. The token is selected to be copied by hand.
      field.current?.select();
      setCopied('by_hand');
    }
  }

  return (
    <div data-step="secret" className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Copy the token now</DialogTitle>
        <DialogDescription>
          "{created.token.name}" is made. Give this token to the agent, with the address of the agent endpoint.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-1.5">
        <Label htmlFor={secretId}>Token</Label>
        <div className="flex gap-2">
          <Input
            ref={field}
            id={secretId}
            data-slot="token-secret"
            readOnly
            value={created.secret}
            onFocus={(event) => event.target.select()}
            spellCheck={false}
            aria-describedby={noteId}
            className="font-mono"
          />
          <Button variant="outline" onClick={() => void copy()}>
            {copied === 'yes' ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied === 'yes' ? 'Copied' : 'Copy'}
          </Button>
        </div>
        {copied === 'by_hand' ? (
          <FieldHint role="status">This browser did not let the page copy it. The token is selected, so copy it by hand.</FieldHint>
        ) : null}
      </div>

      <Alert id={noteId} variant="warning">
        <TriangleAlert aria-hidden />
        <AlertDescription className="text-foreground">
          This is the only time the token is shown. It cannot be shown again, so copy it before you close this window.
          If it is lost, revoke the token and create a new one.
        </AlertDescription>
      </Alert>

      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </div>
  );
}

function CreateTokenFlow({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [maySpend, setMaySpend] = useState(false);
  const [limit, setLimit] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ field: string | null; message: string } | null>(null);
  const [created, setCreated] = useState<AgentTokenCreatedResponse | null>(null);
  const nameId = useId();
  const spendId = useId();
  const spendHintId = useId();
  const limitId = useId();
  const problemId = useId();

  if (created) return <SecretOnce created={created} onDone={onDone} />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const dailyCreditLimit = maySpend ? dailyLimitOf(limit) : null;
    if (maySpend && dailyCreditLimit === null) {
      setProblem({
        field: 'dailyCreditLimit',
        message: `A token that may spend needs a daily credit limit, a whole number from 1 to ${formatNumber(MAX_DAILY_CREDIT_LIMIT)}.`,
      });
      return;
    }

    setPending(true);
    setProblem(null);
    try {
      const answer = await createAgentToken(
        dailyCreditLimit === null ? { name: name.trim(), maySpend: false } : { name: name.trim(), maySpend: true, dailyCreditLimit },
      );
      // The new token is in the list at once, and the list is read again for what the server holds.
      queryClient.setQueryData(agentTokensQuery.queryKey, (held) => ({
        tokens: [answer.token, ...(held?.tokens ?? []).filter((token) => token.id !== answer.token.id)],
      }));
      void queryClient.invalidateQueries({ queryKey: agentTokensQuery.queryKey });
      setCreated(answer);
    } catch (error) {
      setProblem(problemInWords(error, FIELD_LABELS));
    } finally {
      setPending(false);
    }
  }

  const invalid = (field: string) => (problem?.field === field ? true : undefined);
  const describedBy = (field: string) => (problem?.field === field ? problemId : undefined);

  return (
    <form data-step="input" onSubmit={submit} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>Create a token</DialogTitle>
        <DialogDescription>A token lets one AI agent reach this workspace. It reads only, unless you let it spend.</DialogDescription>
      </DialogHeader>

      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>Name</Label>
        <Input
          id={nameId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Weekly review agent"
          maxLength={MAX_NAME_CHARACTERS}
          autoComplete="off"
          aria-invalid={invalid('name')}
          aria-describedby={describedBy('name')}
        />
        <FieldHint>To tell this token from the others in the list.</FieldHint>
      </div>

      <div className="grid gap-3 border-t border-border pt-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor={spendId}>May spend credits</Label>
            <FieldHint id={spendHintId}>
              With this on, the agent can search ads by keyword and add competitors, which use {dataSourceName} credits.
              With it off, the agent only reads what the workspace holds.
            </FieldHint>
          </div>
          <Switch
            id={spendId}
            checked={maySpend}
            aria-describedby={spendHintId}
            onCheckedChange={(next) => {
              setMaySpend(next);
              setProblem(null);
            }}
          />
        </div>
        {maySpend ? (
          <div className="grid gap-1.5">
            <Label htmlFor={limitId}>Daily credit limit</Label>
            <Input
              id={limitId}
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
              placeholder="50"
              inputMode="numeric"
              autoComplete="off"
              required
              aria-required
              aria-invalid={invalid('dailyCreditLimit')}
              aria-describedby={describedBy('dailyCreditLimit')}
              className="w-40 font-mono"
            />
            <FieldHint>The most credits this token may use in one day. A day runs from midnight to midnight in UTC.</FieldHint>
          </div>
        ) : null}
      </div>

      {problem ? <FieldError id={problemId}>{problem.message}</FieldError> : null}

      <DialogFooter>
        <Button variant="ghost" onClick={onDone} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" pending={pending} disabled={name.trim() === ''}>
          Create token
        </Button>
      </DialogFooter>
    </form>
  );
}

function TokenTable({ tokens, onRevoke }: { tokens: AgentTokenSummary[]; onRevoke: (token: AgentTokenSummary) => void }) {
  const now = Date.now();
  return (
    <TableCard data-slot="agent-tokens">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Access</TableHead>
            <TableHead className="text-right">Daily limit</TableHead>
            <TableHead>Created</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((token) => (
            <TableRow key={token.id} data-token-id={token.id}>
              <TableCell className="min-w-36 font-medium break-words">{token.name}</TableCell>
              <TableCell>
                {token.maySpend ? <Badge variant="warning">May spend</Badge> : <Badge variant="outline">Read-only</Badge>}
              </TableCell>
              <TableCell className="text-right whitespace-nowrap tabular-nums">
                {token.dailyCreditLimit === null ? (
                  <span className="text-muted-foreground">-</span>
                ) : (
                  formatCredits(token.dailyCreditLimit)
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(token.createdAt)}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">
                {token.lastUsedAt === null ? 'Never' : sentenceCase(formatRelative(token.lastUsedAt, now))}
              </TableCell>
              <TableCell className="text-right">
                <Button variant="outline" size="sm" aria-label={`Revoke ${token.name}`} onClick={() => onRevoke(token)}>
                  Revoke
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}

/** The section of the settings page for the agent endpoint and its tokens. */
export function AgentTokensSection(_: SettingsSectionProps) {
  const queryClient = useQueryClient();
  const tokens = useQuery(agentTokensQuery);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<AgentTokenSummary | null>(null);
  const [revokePending, setRevokePending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // An agent runs somewhere else, so it needs the address this page was opened at.
  const endpoint = `${window.location.origin}/mcp`;

  async function revoke(token: AgentTokenSummary) {
    setRevokePending(true);
    setProblem(null);
    try {
      await revokeAgentToken(token.id);
      queryClient.setQueryData(agentTokensQuery.queryKey, (held) =>
        held ? { tokens: held.tokens.filter((one) => one.id !== token.id) } : held,
      );
      void queryClient.invalidateQueries({ queryKey: agentTokensQuery.queryKey });
    } catch (error) {
      setProblem(`"${token.name}" could not be revoked. ${problemMessage(error)}`);
    } finally {
      setRevokePending(false);
      setRevoking(null);
    }
  }

  return (
    <section className="space-y-3" data-slot="settings-agent-tokens">
      <SectionHeader
        title="Agent access"
        hint="An AI agent reads this workspace through the agent endpoint, with a token made here."
      />
      <div className="space-y-4">
        <SettingRow label="Agent endpoint" hint="The address an agent connects to. It speaks MCP over HTTP.">
          <code data-slot="agent-endpoint" className="font-mono text-sm break-all text-muted-foreground">
            {endpoint}
          </code>
        </SettingRow>
        <SettingRow label="Header" hint="The agent sends its token in this header with every request.">
          <code data-slot="agent-header" className="font-mono text-sm break-all text-muted-foreground">
            Authorization: Bearer &lt;token&gt;
          </code>
        </SettingRow>
        <SettingRow
          label="Tokens"
          hint="Give each agent a token of its own, so one can be revoked without the others."
        >
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden />
            Create token
          </Button>
        </SettingRow>

        {problem ? <FieldError>{problem}</FieldError> : null}

        {tokens.data ? (
          tokens.data.tokens.length === 0 ? (
            <EmptyState
              size="sm"
              title="No tokens yet"
              description="A token lets an AI agent read what this workspace tracks: its competitors, their ads and what changed. A token that may spend can also search ads and add competitors, up to a daily credit limit you set."
            />
          ) : (
            <TokenTable tokens={tokens.data.tokens} onRevoke={setRevoking} />
          )
        ) : tokens.isPending ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <ErrorState
            variant="inline"
            message={`The tokens could not be loaded. ${problemMessage(tokens.error)}`}
            onRetry={() => void tokens.refetch()}
            isRetrying={tokens.isFetching}
          />
        )}
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        {creating ? (
          <DialogContent className="sm:max-w-lg" data-slot="create-token">
            <CreateTokenFlow onDone={() => setCreating(false)} />
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={revoking !== null} onOpenChange={(open) => !open && !revokePending && setRevoking(null)}>
        {revoking ? (
          <DialogContent role="alertdialog" showCloseButton={false} className="sm:max-w-md">
            <DialogHeader className="pr-0">
              <DialogTitle className="leading-snug">Revoke {revoking.name}?</DialogTitle>
              <DialogDescription>
                An agent that uses this token is turned away from now on, and this cannot be undone. The credits it used
                stay on the usage page.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" disabled={revokePending} onClick={() => setRevoking(null)}>
                Keep it
              </Button>
              <Button variant="destructive" pending={revokePending} onClick={() => void revoke(revoking)}>
                Revoke token
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </section>
  );
}
