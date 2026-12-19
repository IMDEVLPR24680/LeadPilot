'use client';

import * as React from 'react';
import Link from 'next/link';
import { Eye, Pause, Pencil, Play, Plus, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import {
  ACTION_LABELS,
  AUTOMATION_EVENTS,
  AUTOMATION_RUN_STATUSES,
  CONDITION_FIELDS,
  CONDITION_FIELD_KEYS,
  CONDITION_OPS,
  EVENT_LABELS,
  OP_LABELS,
  describeRule,
  type AppSettingsItem,
  type AutomationAction,
  type AutomationActionType,
  type AutomationPreview,
  type AutomationRuleInput,
  type AutomationRuleItem,
  type AutomationRunItem,
  type AutomationRunStatusValue,
  type Condition,
  type ConditionField,
  type IndustryItem,
  type Paginated,
  type TemplateItem,
  type UserListItem,
} from '@leadpilot/shared';
import { api, errorMessage } from '@/lib/api';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';
import { Empty, PageHeader, RequirePage } from '@/components/page';
import { DryRunBadge, Pager, when, type Notice } from '@/components/messaging/common';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { cn } from '@/lib/utils';

type Tab = 'rules' | 'runs' | 'settings';

const RUN_BADGE: Record<
  AutomationRunStatusValue,
  'default' | 'secondary' | 'success' | 'warning' | 'destructive' | 'outline'
> = {
  queued: 'secondary',
  running: 'default',
  done: 'success',
  skipped: 'outline',
  failed: 'warning',
  dead: 'destructive',
  dry_run: 'default',
  dismissed: 'secondary',
};
const RUN_LABEL: Record<AutomationRunStatusValue, string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  skipped: 'Skipped',
  failed: 'Retrying',
  dead: 'Failed',
  dry_run: 'Dry run',
  dismissed: 'Dismissed',
};

export default function AutomationPage() {
  return (
    <RequirePage permission="automation:read">
      <Automation />
    </RequirePage>
  );
}

function Automation() {
  const { can } = useSession();
  const manage = can('automation:manage');
  const [tab, setTab] = React.useState<Tab>('rules');
  const [runFilter, setRunFilter] = React.useState<{ ruleId?: string; status?: AutomationRunStatusValue }>(
    {},
  );
  const [notice, setNotice] = React.useState<Notice>(null);
  const settings = useApi<AppSettingsItem>('/automation/settings');

  React.useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const t = p.get('tab');
    if (t === 'runs' || t === 'settings') setTab(t);
    const status = p.get('status');
    if (status && (AUTOMATION_RUN_STATUSES as readonly string[]).includes(status))
      setRunFilter({ status: status as AutomationRunStatusValue });
  }, []);

  return (
    <>
      <PageHeader
        title="Automation"
        description="Rules that react to what happens (a reply, a click, no reply for some days) or run on a schedule. Every message a rule sends still checks the suppression list, consent, send hours and caps."
        actions={<DryRunBadge />}
      />
      {settings.data?.automationPaused ? (
        <Alert variant="error" className="mb-4">
          Automation is paused: no rule runs until it is resumed in Settings.
        </Alert>
      ) : null}
      {notice ? (
        <Alert variant={notice.kind} className="mb-4">
          {notice.text}
        </Alert>
      ) : null}
      <div className="mb-4 flex gap-1 border-b" role="tablist">
        {(['rules', 'runs', 'settings'] as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              tab === t
                ? 'border-primary font-medium'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {t === 'rules' ? 'Rules' : t === 'runs' ? 'Run log' : 'Settings'}
          </button>
        ))}
      </div>
      {tab === 'rules' ? (
        <Rules
          manage={manage}
          onNotice={setNotice}
          onShowRuns={(ruleId) => {
            setRunFilter({ ruleId });
            setTab('runs');
          }}
        />
      ) : null}
      {tab === 'runs' ? (
        <Runs manage={manage} filter={runFilter} onFilter={setRunFilter} onNotice={setNotice} />
      ) : null}
      {tab === 'settings' ? (
        <SettingsTab
          manage={manage}
          settings={settings.data}
          onSaved={settings.reload}
          onNotice={setNotice}
        />
      ) : null}
    </>
  );
}

// ── Rules ───────────────────────────────────────────────────────────────────

function Rules({
  manage,
  onNotice,
  onShowRuns,
}: {
  manage: boolean;
  onNotice: (n: Notice) => void;
  onShowRuns: (ruleId: string) => void;
}) {
  const rules = useApi<AutomationRuleItem[]>('/automation/rules');
  const [editing, setEditing] = React.useState<AutomationRuleItem | 'new' | null>(null);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      onNotice({ kind: 'success', text: ok });
      rules.reload();
    } catch (err) {
      onNotice({ kind: 'error', text: errorMessage(err) });
    }
  };

  if (editing) {
    return (
      <RuleBuilder
        rule={editing === 'new' ? null : editing}
        onCancel={() => setEditing(null)}
        onSaved={(r) => {
          setEditing(null);
          onNotice({
            kind: 'success',
            text: `Saved “${r.name}”.${r.active ? '' : ' It is off: switch it on when you are ready.'}`,
          });
          rules.reload();
        }}
      />
    );
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Rules</CardTitle>
          <CardDescription>
            New rules start switched off. A rule in dry run logs what it would do and sends nothing.
          </CardDescription>
        </div>
        <div className="flex gap-2">
          {manage ? (
            <Button
              variant="outline"
              onClick={() =>
                act(
                  () => api('/automation/process', { method: 'POST' }),
                  'Checked for new events, replies due and scheduled rules.',
                )
              }
              data-testid="process-now"
            >
              <RefreshCw className="size-4" /> Check now
            </Button>
          ) : null}
          {manage ? (
            <Button onClick={() => setEditing('new')} data-testid="new-rule">
              <Plus className="size-4" /> New rule
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent>
        {rules.error ? <Alert variant="error">{rules.error}</Alert> : null}
        {rules.data && !rules.data.length ? <Empty>No rules yet.</Empty> : null}
        <div className="grid gap-3">
          {rules.data?.map((r) => (
            <div key={r.id} className="rounded-lg border p-4" data-testid="rule-row">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{r.name}</span>
                    {r.active ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}
                    {r.dryRun ? <Badge>Dry run</Badge> : null}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{r.summary}</p>
                  {r.description ? (
                    <p className="mt-1 text-xs text-muted-foreground">{r.description}</p>
                  ) : null}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Last 7 days: {r.runs7d.done} done · {r.runs7d.skipped} skipped ·{' '}
                    {r.runs7d.failed + r.runs7d.dead} failed
                    {r.lastRunAt ? ` · last ran ${when(r.lastRunAt)}` : ''}
                  </p>
                  {r.lastError ? (
                    <p className="mt-1 text-xs text-destructive">Last error: {r.lastError}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" onClick={() => onShowRuns(r.id)}>
                    <Eye className="size-4" /> Runs
                  </Button>
                  {manage ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                        <Pencil className="size-4" /> Edit
                      </Button>
                      <Button
                        size="sm"
                        variant={r.active ? 'outline' : 'default'}
                        data-testid="toggle-rule"
                        onClick={() =>
                          act(
                            () =>
                              api(`/automation/rules/${r.id}/active`, {
                                method: 'PUT',
                                json: { active: !r.active },
                              }),
                            r.active ? `Switched off “${r.name}”.` : `Switched on “${r.name}”.`,
                          )
                        }
                      >
                        {r.active ? <Pause className="size-4" /> : <Play className="size-4" />}{' '}
                        {r.active ? 'Switch off' : 'Switch on'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Delete rule"
                        onClick={() => {
                          if (window.confirm(`Delete “${r.name}” and its run log?`))
                            void act(
                              () => api(`/automation/rules/${r.id}`, { method: 'DELETE' }),
                              `Deleted “${r.name}”.`,
                            );
                        }}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Builder ─────────────────────────────────────────────────────────────────

function emptyAction(type: AutomationActionType): AutomationAction {
  switch (type) {
    case 'send_template':
      return { type, channel: 'whatsapp', templateId: '' };
    case 'assign':
      return { type, groupId: null, userId: null };
    case 'tag':
      return { type, add: [], remove: [] };
    case 'pause_campaign':
      return { type, campaignId: null };
    case 'notify':
      return {
        type,
        title: 'Automation alert',
        permission: 'conversations:takeover',
        userId: null,
        email: false,
      };
    case 'set_handler':
      return { type, handler: 'staff' };
  }
}

function RuleBuilder({
  rule,
  onCancel,
  onSaved,
}: {
  rule: AutomationRuleItem | null;
  onCancel: () => void;
  onSaved: (r: AutomationRuleItem) => void;
}) {
  const { can } = useSession();
  const [draft, setDraft] = React.useState<AutomationRuleInput>(
    rule
      ? {
          name: rule.name,
          description: rule.description,
          trigger: rule.trigger,
          conditions: rule.conditions,
          actions: rule.actions,
          dryRun: rule.dryRun,
        }
      : {
          name: '',
          description: '',
          trigger: { type: 'event', event: 'lead.no_response', days: 3, channel: 'email' },
          conditions: { match: 'all', conditions: [] },
          actions: [emptyAction('send_template')],
          dryRun: true,
        },
  );
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<AutomationPreview | null>(null);
  const [busy, setBusy] = React.useState(false);
  const templates = useApi<TemplateItem[]>('/templates');
  const industries = useApi<IndustryItem[]>('/industries');
  const users = useApi<Paginated<UserListItem>>(can('users:read') ? '/users?pageSize=100' : null);
  const groups = useApi<{ id: string; name: string }[]>(can('groups:read') ? '/groups' : null);

  const set = (patch: Partial<AutomationRuleInput>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setPreview(null);
  };
  const setCondition = (i: number, c: Condition) =>
    set({
      conditions: {
        ...draft.conditions,
        conditions: draft.conditions.conditions.map((x, j) => (j === i ? c : x)),
      },
    });
  const setAction = (i: number, a: AutomationAction) =>
    set({ actions: draft.actions.map((x, j) => (j === i ? a : x)) });

  const body = (): AutomationRuleInput => ({ ...draft, description: draft.description?.trim() || null });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = rule
        ? await api<AutomationRuleItem>(`/automation/rules/${rule.id}`, { method: 'PATCH', json: body() })
        : await api<AutomationRuleItem>('/automation/rules', { method: 'POST', json: body() });
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const runPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview(await api<AutomationPreview>('/automation/preview', { method: 'POST', json: body() }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  let summary = '';
  try {
    summary = describeRule(draft);
  } catch {
    summary = '';
  }

  return (
    <Card data-testid="rule-builder">
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle>{rule ? `Edit “${rule.name}”` : 'New rule'}</CardTitle>
          <CardDescription>
            When something happens, if the conditions hold, do the actions in order.
          </CardDescription>
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel} aria-label="Close">
          <X className="size-4" />
        </Button>
      </CardHeader>
      <CardContent className="grid gap-6">
        {error ? <Alert variant="error">{error}</Alert> : null}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name" htmlFor="rule-name">
            <Input
              id="rule-name"
              value={draft.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={120}
            />
          </Field>
          <Field label="Description (optional)" htmlFor="rule-desc">
            <Input
              id="rule-desc"
              value={draft.description ?? ''}
              onChange={(e) => set({ description: e.target.value })}
              maxLength={500}
            />
          </Field>
        </div>

        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">1. When</h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Trigger" htmlFor="rule-trigger">
              <Select
                id="rule-trigger"
                value={draft.trigger.type === 'time' ? 'time' : draft.trigger.event}
                onChange={(e) =>
                  set({
                    trigger:
                      e.target.value === 'time'
                        ? { type: 'time', cron: '0 10 * * 1-5' }
                        : e.target.value === 'lead.no_response'
                          ? { type: 'event', event: 'lead.no_response', days: 3, channel: '' }
                          : { type: 'event', event: e.target.value as (typeof AUTOMATION_EVENTS)[number] },
                  })
                }
              >
                {AUTOMATION_EVENTS.map((ev) => (
                  <option key={ev} value={ev}>
                    {EVENT_LABELS[ev]}
                  </option>
                ))}
                <option value="time">On a schedule</option>
              </Select>
            </Field>
            {draft.trigger.type === 'event' && draft.trigger.event === 'lead.no_response' ? (
              <>
                <Field label="Days without a reply" htmlFor="rule-days">
                  <Input
                    id="rule-days"
                    type="number"
                    min={1}
                    max={90}
                    className="w-28"
                    value={draft.trigger.days ?? 3}
                    onChange={(e) =>
                      draft.trigger.type === 'event' &&
                      set({ trigger: { ...draft.trigger, days: Math.max(1, Number(e.target.value) || 1) } })
                    }
                  />
                </Field>
                <Field label="After our message on" htmlFor="rule-channel">
                  <Select
                    id="rule-channel"
                    value={draft.trigger.channel ?? ''}
                    onChange={(e) =>
                      draft.trigger.type === 'event' &&
                      set({
                        trigger: { ...draft.trigger, channel: e.target.value as '' | 'email' | 'whatsapp' },
                      })
                    }
                  >
                    <option value="">Either channel</option>
                    <option value="email">Email</option>
                    <option value="whatsapp">WhatsApp</option>
                  </Select>
                </Field>
              </>
            ) : null}
            {draft.trigger.type === 'time' ? (
              <Field
                label="Schedule (cron, business time zone)"
                htmlFor="rule-cron"
                hint="e.g. 0 10 * * 1-5 = 10:00 on weekdays"
              >
                <Input
                  id="rule-cron"
                  className="w-56 font-mono"
                  value={draft.trigger.cron}
                  onChange={(e) => set({ trigger: { type: 'time', cron: e.target.value } })}
                />
              </Field>
            ) : null}
          </div>
        </section>

        <section className="grid gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold">2. If</h3>
            <Select
              aria-label="Match"
              className="w-auto"
              value={draft.conditions.match}
              onChange={(e) =>
                set({ conditions: { ...draft.conditions, match: e.target.value as 'all' | 'any' } })
              }
            >
              <option value="all">all of these hold</option>
              <option value="any">any of these holds</option>
            </Select>
          </div>
          {!draft.conditions.conditions.length ? (
            <p className="text-sm text-muted-foreground">No conditions: the rule applies to every lead.</p>
          ) : null}
          {draft.conditions.conditions.map((c, i) => (
            <ConditionRow
              key={i}
              condition={c}
              industries={industries.data ?? []}
              onChange={(next) => setCondition(i, next)}
              onRemove={() =>
                set({
                  conditions: {
                    ...draft.conditions,
                    conditions: draft.conditions.conditions.filter((_, j) => j !== i),
                  },
                })
              }
            />
          ))}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                set({
                  conditions: {
                    ...draft.conditions,
                    conditions: [...draft.conditions.conditions, { field: 'industry', op: 'is', value: '' }],
                  },
                })
              }
              disabled={draft.conditions.conditions.length >= 20}
            >
              <Plus className="size-4" /> Add condition
            </Button>
          </div>
        </section>

        <section className="grid gap-3">
          <h3 className="text-sm font-semibold">3. Then</h3>
          {draft.actions.map((a, i) => (
            <ActionRow
              key={i}
              action={a}
              templates={templates.data ?? []}
              users={users.data?.items ?? null}
              groups={groups.data ?? null}
              onChange={(next) => setAction(i, next)}
              onRemove={
                draft.actions.length > 1
                  ? () => set({ actions: draft.actions.filter((_, j) => j !== i) })
                  : undefined
              }
            />
          ))}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => set({ actions: [...draft.actions, emptyAction('tag')] })}
              disabled={draft.actions.length >= 5}
            >
              <Plus className="size-4" /> Add action
            </Button>
          </div>
        </section>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={draft.dryRun}
            onChange={(e) => set({ dryRun: e.target.checked })}
            data-testid="rule-dry-run"
          />
          Dry run: log what the rule would do, change and send nothing
        </label>

        {summary ? <p className="rounded-md bg-muted p-3 text-sm">{summary}</p> : null}
        {preview ? (
          <div data-testid="rule-preview">
            <Alert variant="info">
              <strong>{preview.matching}</strong> of {preview.checked} match now. {preview.note}
              {preview.examples.length ? (
                <span className="mt-1 block">
                  For example:{' '}
                  {preview.examples.map((e, i) => (
                    <React.Fragment key={e.companyId}>
                      {i ? ', ' : ''}
                      <Link className="text-primary hover:underline" href={`/leads/${e.companyId}`}>
                        {e.name}
                      </Link>
                    </React.Fragment>
                  ))}
                </span>
              ) : null}
            </Alert>
          </div>
        ) : null}
        <div className="flex gap-2">
          <Button onClick={save} disabled={busy || draft.name.trim().length < 2} data-testid="save-rule">
            Save
          </Button>
          <Button variant="outline" onClick={runPreview} disabled={busy}>
            <Eye className="size-4" /> Preview
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const TEXT_CHOICES: Partial<Record<ConditionField, string[]>> = {
  lead_status: ['new', 'review', 'active', 'contacted', 'qualified', 'customer', 'do_not_contact'],
  channel: ['email', 'whatsapp'],
  conversation_status: ['open', 'escalated', 'handed_over', 'closed', 'opted_out'],
  crm_stage: ['new', 'contacted', 'meeting', 'proposal', 'won', 'lost'],
  wa_opt_in: ['unknown', 'opted_in', 'opted_out'],
};

function ConditionRow({
  condition: c,
  industries,
  onChange,
  onRemove,
}: {
  condition: Condition;
  industries: IndustryItem[];
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const kind = CONDITION_FIELDS[c.field].kind;
  const ops = CONDITION_OPS.filter((op) => {
    if (kind === 'number') return ['gte', 'lte', 'is', 'is_not', 'is_set', 'is_not_set'].includes(op);
    if (kind === 'bool') return op === 'is';
    if (kind === 'list') return ['is', 'in', 'not_in', 'contains', 'is_set', 'is_not_set'].includes(op);
    return op !== 'gte' && op !== 'lte';
  });
  const needsValue = c.op !== 'is_set' && c.op !== 'is_not_set';
  const multi = c.op === 'in' || c.op === 'not_in';
  const choices =
    c.field === 'industry'
      ? industries.map((i) => ({ value: i.id, label: i.name }))
      : TEXT_CHOICES[c.field]?.map((v) => ({ value: v, label: v.replace(/_/g, ' ') }));
  const asString = Array.isArray(c.value) ? c.value.join(', ') : c.value === undefined ? '' : String(c.value);

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="condition-row">
      <Select
        aria-label="Field"
        className="w-auto"
        value={c.field}
        onChange={(e) =>
          onChange({
            field: e.target.value as ConditionField,
            op: 'is',
            value: CONDITION_FIELDS[e.target.value as ConditionField].kind === 'bool' ? true : '',
          })
        }
      >
        {CONDITION_FIELD_KEYS.map((f) => (
          <option key={f} value={f}>
            {CONDITION_FIELDS[f].label}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Operator"
        className="w-auto"
        value={c.op}
        onChange={(e) => onChange({ ...c, op: e.target.value as Condition['op'] })}
      >
        {ops.map((op) => (
          <option key={op} value={op}>
            {OP_LABELS[op]}
          </option>
        ))}
      </Select>
      {needsValue ? (
        kind === 'bool' ? (
          <Select
            aria-label="Value"
            className="w-auto"
            value={String(c.value === true)}
            onChange={(e) => onChange({ ...c, value: e.target.value === 'true' })}
          >
            <option value="true">yes</option>
            <option value="false">no</option>
          </Select>
        ) : choices && !multi ? (
          <Select
            aria-label="Value"
            className="w-auto"
            value={asString}
            onChange={(e) => onChange({ ...c, value: e.target.value })}
          >
            <option value="">Choose…</option>
            {choices.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            aria-label="Value"
            className="w-56"
            type={kind === 'number' ? 'number' : 'text'}
            placeholder={
              multi ? (c.field === 'industry' ? 'industry ids, comma-separated' : 'comma-separated') : ''
            }
            value={asString}
            onChange={(e) =>
              onChange({
                ...c,
                value:
                  kind === 'number'
                    ? Number(e.target.value)
                    : multi
                      ? e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      : e.target.value,
              })
            }
          />
        )
      ) : null}
      <Button variant="ghost" size="sm" onClick={onRemove} aria-label="Remove condition">
        <X className="size-4" />
      </Button>
    </div>
  );
}

function ActionRow({
  action: a,
  templates,
  users,
  groups,
  onChange,
  onRemove,
}: {
  action: AutomationAction;
  templates: TemplateItem[];
  users: UserListItem[] | null;
  groups: { id: string; name: string }[] | null;
  onChange: (a: AutomationAction) => void;
  onRemove?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3" data-testid="action-row">
      <Select
        aria-label="Action"
        className="w-auto"
        value={a.type}
        onChange={(e) => onChange(emptyAction(e.target.value as AutomationActionType))}
      >
        {(Object.keys(ACTION_LABELS) as AutomationActionType[]).map((t) => (
          <option key={t} value={t}>
            {ACTION_LABELS[t]}
          </option>
        ))}
      </Select>
      {a.type === 'send_template' ? (
        <>
          <Select
            aria-label="Channel"
            className="w-auto"
            value={a.channel}
            onChange={(e) =>
              onChange({ ...a, channel: e.target.value as 'email' | 'whatsapp', templateId: '' })
            }
          >
            <option value="whatsapp">WhatsApp</option>
            <option value="email">Email</option>
          </Select>
          <Select
            aria-label="Template"
            className="w-auto"
            value={a.templateId}
            onChange={(e) => onChange({ ...a, templateId: e.target.value })}
          >
            <option value="">Choose a template…</option>
            {templates
              .filter((t) => t.channel === a.channel && t.active)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.channel === 'whatsapp' && t.waStatus !== 'approved' ? ' (not approved)' : ''}
                </option>
              ))}
          </Select>
          <span className="text-xs text-muted-foreground">
            Skipped without consent (WhatsApp: opt-in), outside send hours it waits.
          </span>
        </>
      ) : null}
      {a.type === 'assign' ? (
        groups || users ? (
          <Select
            aria-label="Assignee"
            className="w-auto"
            value={a.groupId ? `g:${a.groupId}` : a.userId ? `u:${a.userId}` : ''}
            onChange={(e) => {
              const [k, id] = e.target.value.split(':');
              onChange({ ...a, groupId: k === 'g' ? id! : null, userId: k === 'u' ? id! : null });
            }}
          >
            <option value="">Choose…</option>
            {groups?.length ? (
              <optgroup label="In turn within a group">
                {groups.map((g) => (
                  <option key={g.id} value={`g:${g.id}`}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {users?.length ? (
              <optgroup label="A person">
                {users
                  .filter((u) => u.status === 'active')
                  .map((u) => (
                    <option key={u.id} value={`u:${u.id}`}>
                      {u.name}
                    </option>
                  ))}
              </optgroup>
            ) : null}
          </Select>
        ) : (
          <span className="text-xs text-muted-foreground">
            You need access to users or groups to pick an assignee.
          </span>
        )
      ) : null}
      {a.type === 'tag' ? (
        <>
          <Input
            aria-label="Tags to add"
            className="w-48"
            placeholder="add: hot, engaged"
            defaultValue={a.add.join(', ')}
            onBlur={(e) =>
              onChange({
                ...a,
                add: e.target.value
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean),
              })
            }
          />
          <Input
            aria-label="Tags to remove"
            className="w-48"
            placeholder="remove: cold"
            defaultValue={a.remove.join(', ')}
            onBlur={(e) =>
              onChange({
                ...a,
                remove: e.target.value
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean),
              })
            }
          />
        </>
      ) : null}
      {a.type === 'pause_campaign' ? (
        <span className="text-sm text-muted-foreground">The campaign the lead came from</span>
      ) : null}
      {a.type === 'notify' ? (
        <>
          <Input
            aria-label="Notification title"
            className="w-64"
            value={a.title}
            onChange={(e) => onChange({ ...a, title: e.target.value })}
            maxLength={140}
          />
          <Select
            aria-label="Who"
            className="w-auto"
            value={a.userId ? `u:${a.userId}` : `p:${a.permission ?? 'conversations:takeover'}`}
            onChange={(e) => {
              const [k, ...rest] = e.target.value.split(':');
              const v = rest.join(':');
              onChange({ ...a, userId: k === 'u' ? v : null, permission: k === 'p' ? v : null });
            }}
          >
            <option value="p:conversations:takeover">Inbox staff</option>
            <option value="p:campaigns:manage">Campaign managers</option>
            <option value="p:automation:manage">Automation managers</option>
            {users
              ?.filter((u) => u.status === 'active')
              .map((u) => (
                <option key={u.id} value={`u:${u.id}`}>
                  {u.name}
                </option>
              ))}
          </Select>
          {a.userId ? (
            <label className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                checked={a.email}
                onChange={(e) => onChange({ ...a, email: e.target.checked })}
              />{' '}
              also by email
            </label>
          ) : null}
        </>
      ) : null}
      {a.type === 'set_handler' ? (
        <Select
          aria-label="Handler"
          className="w-auto"
          value={a.handler}
          onChange={(e) => onChange({ ...a, handler: e.target.value as 'cro' | 'staff' })}
        >
          <option value="staff">staff</option>
          <option value="cro">the CRO agent</option>
        </Select>
      ) : null}
      {onRemove ? (
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onRemove} aria-label="Remove action">
          <X className="size-4" />
        </Button>
      ) : null}
    </div>
  );
}

// ── Run log ─────────────────────────────────────────────────────────────────

function Runs({
  manage,
  filter,
  onFilter,
  onNotice,
}: {
  manage: boolean;
  filter: { ruleId?: string; status?: AutomationRunStatusValue };
  onFilter: (f: { ruleId?: string; status?: AutomationRunStatusValue }) => void;
  onNotice: (n: Notice) => void;
}) {
  const [page, setPage] = React.useState(1);
  const rules = useApi<AutomationRuleItem[]>('/automation/rules');
  const qs = new URLSearchParams({
    page: String(page),
    pageSize: '50',
    ...(filter.ruleId ? { ruleId: filter.ruleId } : {}),
    ...(filter.status ? { status: filter.status } : {}),
  });
  const runs = useApi<Paginated<AutomationRunItem>>(`/automation/runs?${qs}`);

  const act = async (path: string, ok: string) => {
    try {
      await api(path, { method: 'POST' });
      onNotice({ kind: 'success', text: ok });
      runs.reload();
    } catch (err) {
      onNotice({ kind: 'error', text: errorMessage(err) });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Run log</CardTitle>
        <CardDescription>
          Every time a rule fired, what it did or why it skipped. Failed runs are retried 5 times with growing
          waits, then kept here for staff to retry or dismiss.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex flex-wrap gap-2">
          <Select
            aria-label="Rule"
            className="w-auto"
            value={filter.ruleId ?? ''}
            onChange={(e) => (setPage(1), onFilter({ ...filter, ruleId: e.target.value || undefined }))}
          >
            <option value="">All rules</option>
            {rules.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Status"
            className="w-auto"
            value={filter.status ?? ''}
            onChange={(e) => (
              setPage(1),
              onFilter({
                ...filter,
                status: (e.target.value || undefined) as AutomationRunStatusValue | undefined,
              })
            )}
          >
            <option value="">Any status</option>
            {AUTOMATION_RUN_STATUSES.map((s) => (
              <option key={s} value={s}>
                {RUN_LABEL[s]}
              </option>
            ))}
          </Select>
          <Button variant="ghost" size="sm" onClick={runs.reload}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
        </div>
        {runs.error ? <Alert variant="error">{runs.error}</Alert> : null}
        {runs.data && !runs.data.items.length ? <Empty>No runs yet.</Empty> : null}
        {runs.data?.items.length ? (
          <Table>
            <THead>
              <TR>
                <TH>When</TH>
                <TH>Rule</TH>
                <TH>Lead</TH>
                <TH>Result</TH>
                <TH>Details</TH>
                {manage ? <TH /> : null}
              </TR>
            </THead>
            <TBody>
              {runs.data.items.map((r) => (
                <TR key={r.id} data-testid="run-row">
                  <TD className="whitespace-nowrap text-xs">{when(r.createdAt)}</TD>
                  <TD>{r.rule.name}</TD>
                  <TD>
                    {r.company ? (
                      <Link className="text-primary hover:underline" href={`/leads/${r.company.id}`}>
                        {r.company.name}
                      </Link>
                    ) : (
                      '—'
                    )}
                    {r.conversationId ? (
                      <Link
                        className="ml-2 text-xs text-muted-foreground hover:underline"
                        href={`/conversations?id=${r.conversationId}`}
                      >
                        conversation
                      </Link>
                    ) : null}
                  </TD>
                  <TD>
                    <Badge variant={RUN_BADGE[r.status]}>{RUN_LABEL[r.status]}</Badge>
                  </TD>
                  <TD className="max-w-md text-xs text-muted-foreground">
                    {r.log.length ? r.log.map((l, i) => <div key={i}>{l.result}</div>) : null}
                    {r.skipReason && !r.log.length ? <div>{r.skipReason}</div> : null}
                    {r.status === 'queued' && r.skipReason ? <div>{r.skipReason}</div> : null}
                    {r.error ? <div className="text-destructive">{r.error}</div> : null}
                  </TD>
                  {manage ? (
                    <TD className="whitespace-nowrap">
                      {r.status === 'dead' || r.status === 'failed' ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => act(`/automation/runs/${r.id}/retry`, 'Queued again.')}
                          >
                            <RotateCcw className="size-4" /> Retry
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(`/automation/runs/${r.id}/dismiss`, 'Dismissed.')}
                          >
                            Dismiss
                          </Button>
                        </>
                      ) : null}
                    </TD>
                  ) : null}
                </TR>
              ))}
            </TBody>
          </Table>
        ) : null}
        {runs.data ? (
          <Pager
            page={runs.data.page}
            pageSize={runs.data.pageSize}
            total={runs.data.total}
            onPage={setPage}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsTab({
  manage,
  settings,
  onSaved,
  onNotice,
}: {
  manage: boolean;
  settings: AppSettingsItem | null;
  onSaved: () => void;
  onNotice: (n: Notice) => void;
}) {
  const [tz, setTz] = React.useState(settings?.timeZone ?? 'Asia/Karachi');
  React.useEffect(() => {
    if (settings) setTz(settings.timeZone);
  }, [settings]);
  if (!settings) return null;
  const save = async (patch: Partial<AppSettingsItem>) => {
    try {
      await api('/automation/settings', { method: 'PUT', json: { ...settings, timeZone: tz, ...patch } });
      onNotice({ kind: 'success', text: 'Settings saved.' });
      onSaved();
    } catch (err) {
      onNotice({ kind: 'error', text: errorMessage(err) });
    }
  };
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Pause all automation</CardTitle>
          <CardDescription>
            Stops every rule at once. Events that happen while paused are not replayed later.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant={settings.automationPaused ? 'default' : 'destructive'}
            disabled={!manage}
            data-testid="kill-switch"
            onClick={() => save({ automationPaused: !settings.automationPaused })}
          >
            {settings.automationPaused ? <Play className="size-4" /> : <Pause className="size-4" />}
            {settings.automationPaused ? 'Resume automation' : 'Pause automation'}
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Business time zone</CardTitle>
          <CardDescription>
            Used for scheduled rules and for the days on the analytics dashboard.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-end gap-2">
          <Field label="Time zone (IANA name)" htmlFor="tz">
            <Input id="tz" value={tz} onChange={(e) => setTz(e.target.value)} disabled={!manage} />
          </Field>
          {manage ? <Button onClick={() => save({ timeZone: tz })}>Save</Button> : null}
        </CardContent>
      </Card>
      <Card className="md:col-span-2">
        <CardHeader>
          <CardTitle>Built-in limits</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>At most one automated message per contact in 24 hours, across all rules.</li>
            <li>No more follow-ups after 3 unanswered ones; a reply resets the count.</li>
            <li>
              WhatsApp messages only to contacts who opted in, using Meta-approved templates. Others are
              skipped and logged.
            </li>
            <li>
              Messages wait for the campaign&apos;s send window, or 9:00–18:00 on working days in the
              contact&apos;s country.
            </li>
            <li>Suppressed contacts are never messaged; domain and number caps are shared with campaigns.</li>
            <li>An event caused by automation can trigger more rules only 3 steps deep.</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
