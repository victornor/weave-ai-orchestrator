import { useState, type ReactNode } from 'react';
import { projectLabel, type EmployeeView, type EmployeeDuty, type Project } from '@weave-ai/shared';
import { ModelControls } from './settings/sections/Models';
import type { ModelSetting } from '../api/types';
import { useProjects, useModels, useMcpServers, useRuntimes } from '../api/hooks';
import { useWs } from '../api/context';
import { A, useSearchParams } from '../app/link';
import { Button } from '../components/Button';
import { SkeletonRows } from '../components/Skeleton';
import { EmptyState, ErrorState, messageOf } from '../components/States';
import { V2Page } from './V2Page';
import { useEmployees, useEmployeeAction } from './employees';

const field =
  'w-full min-w-0 rounded-r4 border border-line-2 bg-bg-input px-2 py-1.5 text-meta text-text-1 focus:border-accent-edge';
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-micro text-text-3">
      {label}
      {children}
    </label>
  );
}
function Failure({ error }: { error: unknown }) {
  return error ? (
    <p role="alert" className="text-meta text-failed">
      {messageOf(error)}
    </p>
  ) : null;
}
function Profile({
  projects,
  e,
  project,
  close,
}: {
  projects: Project[];
  e?: EmployeeView;
  project: string;
  close: () => void;
}) {
  const action = useEmployeeAction(),
    models = useModels(),
    servers = useMcpServers();
  const p = e?.profile;
  const ws = useWs();
  const runtimes = useRuntimes();
  const [custom, setCustom] = useState<ModelSetting | null>(e?.employeeModel ?? null);
  const [preset, setPreset] = useState(e?.workerModelId ?? '');
  return (
    <form
      className="v2-card flex flex-col gap-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        const { projectId, token, workerModelId, disconnect, ...rest } = Object.fromEntries(f);
        delete rest.server;
        action.mutate(
          {
            path: (e?.id ?? 'new') + '/settings',
            body: {
              projectId,
              mcpServers: servers.data?.servers.length ? f.getAll('server') : undefined,
              workerModelId: custom ? null : workerModelId || null,
              employeeModel: custom ? {runtime: custom.runtime, model: custom.model, effort: custom.effort} : null,
              token,
              disconnect: !!disconnect,
              profile: { ...rest, manageDuties: f.has('manageDuties') },
            },
          },
          { onSuccess: close },
        );
      }}
    >
      <h2 className="text-ui font-medium text-text-1">{e ? 'Employee settings' : 'Hire an employee'}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Project">
          <select
            name="projectId"
            required
            disabled={!!e}
            className={field}
            defaultValue={e?.projectId || project || projects[0]?.id}
          >
            {projects.map((x) => (
              <option key={x.id} value={x.id}>
                {projectLabel(x)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Model configuration">
          <select className={field} name="workerModelId" value={custom ? '__custom' : preset} onChange={(event) => {
            const id = event.target.value;
            if (id === '__custom') {
              const setting = models.data?.workerOptions?.find(o => o.id === preset) ?? models.data?.workers;
              setCustom({runtime:setting?.runtime ?? 'codex', model:setting?.model ?? null, effort:setting?.effort});
            } else {
              setCustom(null);
              setPreset(id);
            }
          }}>
            <option value="__custom">Custom CLI, model and thinking</option>
            <option value="">Workspace worker setting</option>
            {models.data?.workerOptions
              ?.filter((o) => o.runtime)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {[o.id, o.runtime, o.model, o.effort].filter(Boolean).join(' · ')}
                </option>
              ))}
          </select>
        </Field>
        {custom && <div className="sm:col-span-2">
          <ModelControls basic label="Employee" workspace={ws} setting={custom} runtimes={runtimes.data ?? []} onChange={setCustom} />
          {e && <p className="mt-1 text-micro text-text-3">Changing CLI starts a new runtime session. The transcript and employee playbook stay available.</p>}
        </div>}
        <Field label="Name">
          <input className={field} name="name" required maxLength={64} defaultValue={p?.name} placeholder="Mira" />
        </Field>
        <Field label="Position">
          <input className={field} name="position" required defaultValue={p?.position} placeholder="Operations manager" />
        </Field>
      </div>
      <Field label="Mission and operating rules">
        <textarea
          rows={4}
          required
          className={field}
          name="instructions"
          defaultValue={p?.instructions}
          placeholder="Own the nightly export. Verify delivery by 07:00 and flag missing files."
        />
      </Field>
      <Field label="Personality">
        <input
          className={field}
          name="personality"
          defaultValue={p?.personality}
          placeholder="Concise, direct, include evidence"
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Ticket permissions">
          <select className={field} name="tickets" defaultValue={p?.tickets ?? 'implement'}>
            <option value="observe">Observe only</option>
            <option value="file">File unassigned tickets</option>
            <option value="delegate">File and delegate</option>
            <option value="implement">File, delegate and implement on request</option>
          </select>
        </Field>
        <Field label="Time zone">
          <input
            className={field}
            required
            name="timezone"
            defaultValue={p?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-meta text-text-2">
        <input type="checkbox" name="manageDuties" defaultChecked={p?.manageDuties ?? true} />
        Allow edits to scheduled responsibilities
      </label>
      {servers.data?.servers.length ? (
        <fieldset className="v2-card divide-y divide-line-1">
          <legend className="px-2 text-micro text-text-3">Allowed MCP servers</legend>
          {servers.data.servers.map((server) => (
            <label key={server.name} className="flex items-center gap-2 p-2 text-meta text-text-2">
              <input
                type="checkbox"
                name="server"
                value={server.name}
                defaultChecked={e?.mcpServers.includes(server.name)}
              />
              {server.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="border-t border-line-1 pt-3 text-meta text-text-2">
        Telegram {e?.username ? '· @' + e.username : '· optional'}
      </div>
      <Field label="Dedicated bot token">
        <input
          type="password"
          autoComplete="new-password"
          className={field}
          name="token"
          placeholder={e?.botId ? 'Leave blank to keep the current token' : 'Token from BotFather'}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Your Telegram user ID">
          <input className={field} inputMode="numeric" name="owner" defaultValue={p?.owner} />
        </Field>
        <Field label="Allowed group ID (optional)">
          <input className={field} name="group" defaultValue={p?.group} placeholder="-100…" />
        </Field>
      </div>
      <p className="text-micro text-text-3">
        Start a private chat with the bot to receive reports. In a trusted group, mention the bot or reply to it. The
        employee shares its conversation context across channels.
      </p>
      {e?.botId && (
        <label className="text-meta">
          <input type="checkbox" name="disconnect" /> Disconnect Telegram
        </label>
      )}
      <Failure error={action.error} />
      <div className="flex justify-end gap-2">
        <Button disabled={action.isPending} onClick={close}>
          Cancel
        </Button>
        <Button disabled={action.isPending || models.isLoading || servers.isLoading} variant="primary" type="submit">
          {action.isPending ? 'Saving…' : e ? 'Save changes' : 'Hire employee'}
        </Button>
      </div>
    </form>
  );
}
function DutyEditor({ e, d, close }: { e: EmployeeView; d?: EmployeeDuty; close: () => void }) {
  const s = d?.spec,
    action = useEmployeeAction();
  const [cadence, set] = useState<string>(s?.cadence ?? 'daily');
  return (
    <form
      className="flex flex-col gap-3 rounded-r6 border border-line-2 p-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        action.mutate(
          {
            path: e.id + '/duties',
            body: {
              id: d?.id,
              spec: {
                ...Object.fromEntries(f),
                enabled: true,
                day: Number(f.get('day') || 1),
                minutes: Number(f.get('minutes') || 60),
              },
            },
          },
          { onSuccess: close },
        );
      }}
    >
      <Field label="Responsibility">
        <textarea
          className={field}
          rows={2}
          name="instruction"
          required
          defaultValue={s?.instruction}
          placeholder="Summarize failures since the previous report."
        />
      </Field>
      <div className="flex flex-wrap gap-3">
        <Field label="Repeat">
          <select className={field} name="cadence" value={cadence} onChange={(ev) => set(ev.target.value)}>
            <option value="interval">Every N minutes</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </Field>
        {cadence === 'interval' ? (
          <Field label="Minutes">
            <input required type="number" min={5} name="minutes" className={field} defaultValue={s?.minutes ?? 60} />
          </Field>
        ) : (
          <Field label={e.profile.timezone}>
            <input type="time" required className={field} name="time" defaultValue={s?.time ?? '09:00'} />
          </Field>
        )}
        {cadence === 'weekly' && (
          <Field label="Weekday">
            <select className={field} name="day" defaultValue={s?.day}>
              {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day, i) => (
                <option key={day} value={i + 1}>
                  {day}
                </option>
              ))}
            </select>
          </Field>
        )}
        {cadence === 'monthly' && (
          <Field label="Day of month">
            <input type="number" required min={1} max={31} className={field} name="day" defaultValue={s?.day ?? 1} />
          </Field>
        )}
      </div>
      <Field label="Health endpoint (optional)">
        <input
          type="url"
          className={field}
          name="probe"
          defaultValue={s?.probe}
          placeholder="https://service.example/health"
        />
      </Field>
      <p className="text-micro text-text-3">
        A URL runs a HEAD check instead of a model task. Only failures and recoveries send alerts. Use a URL without
        credentials.
      </p>
      <Failure error={action.error} />
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={close}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={action.isPending} variant="primary">
          Save and enable
        </Button>
      </div>
    </form>
  );
}
function Card({ e, project, edit }: { e: EmployeeView; project: string; edit: () => void }) {
  const ws = useWs(),
    action = useEmployeeAction();
  const [tab, setTab] = useState(''),
    [editing, setEditing] = useState(''),
    [confirm, setConfirm] = useState('');
  const run = (path: string, body?: unknown) =>
    action.mutate({ path: e.id + '/' + path, body }, { onSuccess: () => setConfirm('') });
  const paused = e.state === 'paused';
  return (
    <section className="v2-card divide-y divide-line-1">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <div className="min-w-0 basis-full break-words sm:flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="break-words text-ui font-medium text-text-1">{e.profile.name}</h2>
            <span className="v2-tag">{paused ? 'paused' : e.ticketId ? 'implementing' : e.status}</span>
          </div>
          <div className="mt-1 text-meta text-text-3">
            {project} · {e.profile.position}
            {e.username ? ' · @' + e.username : ''}
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={!!e.ticketId}
          title={e.ticketId ? 'Finish the current ticket before changing settings' : undefined}
          onClick={edit}
        >
          Settings
        </Button>
        <Button size="sm" disabled={action.isPending} onClick={() => run('state', { state: paused ? 'active' : 'paused' })}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <A className="v2-link text-meta" to="/w/$ws/workers/$workerId" params={{ ws, workerId: e.id }}>
          Open chat
        </A>
      </div>
      {e.error && <p className="p-3 text-meta text-failed">{e.error}</p>}
      <div className="flex flex-wrap gap-1 p-2">
        {['Responsibilities', 'Tickets', 'Activity', 'Knowledge', 'About'].map((t, i) => (
          <Button
            key={t}
            size="sm"
            variant={tab === t ? 'secondary' : 'ghost'}
            aria-expanded={tab === t}
            onClick={() => {
              setTab(tab === t ? '' : t);
              setConfirm('');
            }}
          >
            {t}
            {i < 2 ? ' ' + (i === 0 ? e.duties.length : e.tickets.length) : ''}
          </Button>
        ))}
      </div>
      {tab && (
        <div className="flex flex-col gap-3 p-3 text-meta text-text-2">
          {tab === 'Responsibilities' && (
            <>
              {e.duties.map((d) =>
                editing === d.id ? (
                  <DutyEditor key={d.id} e={e} d={d} close={() => setEditing('')} />
                ) : (
                  <div key={d.id} className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 basis-full break-words sm:flex-1">
                      <p className="break-words">{d.spec.instruction}</p>
                      <p className="text-micro text-text-3">
                        {d.spec.probe ? 'HTTP · ' : ''}
                        {d.spec.cadence} · {d.nextAt ? 'Next ' + new Date(d.nextAt).toLocaleString() : 'Paused'}
                        {d.lastResult ? ' · ' + d.lastResult : ''}
                      </p>
                    </div>
                    <Button size="sm" disabled={paused || action.isPending} onClick={() => run('duties/' + d.id + '/run')}>
                      Run now
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(d.id)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => run('duties', { id: d.id, spec: { ...d.spec, enabled: !d.spec.enabled } })}
                    >
                      {d.spec.enabled ? 'Pause' : 'Enable'}
                    </Button>
                    <Button
                      size="sm"
                      variant={confirm === d.id ? 'danger' : 'ghost'}
                      onClick={() => (confirm === d.id ? run('duties/' + d.id + '/remove') : setConfirm(d.id))}
                    >
                      {confirm === d.id ? 'Confirm removal' : 'Remove'}
                    </Button>
                  </div>
                ),
              )}
              {!e.duties.length && !editing && <p>Assign a recurring check or report here or in chat.</p>}
              {editing === 'new' ? (
                <DutyEditor e={e} close={() => setEditing('')} />
              ) : (
                <div>
                  <Button size="sm" onClick={() => setEditing('new')}>
                    Add responsibility
                  </Button>
                </div>
              )}
            </>
          )}
          {tab === 'Tickets' && (
            <>
              {e.tickets.map((t) => (
                <A
                  key={t.id}
                  to="/w/$ws/tickets/$ticketId"
                  params={{ ws, ticketId: t.identifier }}
                  className="flex flex-wrap gap-2"
                >
                  <span className="ac-mono text-accent-link">{t.identifier}</span>
                  {t.title}
                  <span className="ml-auto v2-tag">{t.status}</span>
                </A>
              ))}
              <p>Choose this employee in New ticket or the ticket’s Actions menu.</p>
              <A to="/w/$ws/work" params={{ ws }} search={{ project: e.projectId }} className="v2-link">
                Open project work
              </A>
            </>
          )}
          {tab === 'Activity' &&
            e.events.map((x) => (
              <div key={x.id} className="flex flex-wrap gap-2">
                <time className="ac-mono text-micro text-text-3">{new Date(x.createdAt).toLocaleString()}</time>
                {x.summary}
              </div>
            ))}
          {tab === 'Knowledge' && (
            <>
              <h3 className="font-medium text-text-1">Employee playbook</h3>
              <p className="whitespace-pre-wrap break-words">
                {e.playbook || 'Lessons and procedures saved by the employee appear here.'}
              </p>
              <A to="/w/$ws/knowledge" params={{ ws }} search={{ project: e.projectId }} className="v2-link">
                Project knowledge
              </A>
            </>
          )}
          {tab === 'About' && (
            <>
              <p className="whitespace-pre-wrap">{e.profile.instructions}</p>
              <p>{e.profile.personality}</p>
              <p>
                {e.employeeModel ? [e.employeeModel.runtime,e.employeeModel.model,e.employeeModel.effort].filter(Boolean).join(' · ') : e.workerModelId ?? 'Workspace default'} · {e.profile.timezone} · {e.profile.tickets}
              </p>

              <div>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!!e.ticketId || action.isPending}
                  onClick={() => (confirm === 'retire' ? run('state', { state: 'retired' }) : setConfirm('retire'))}
                >
                  {confirm === 'retire' ? 'Confirm retirement' : 'Retire employee'}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      <Failure error={action.error} />
    </section>
  );
}
export function V2EmployeesPage() {
  const projects = useProjects(),
    list = useEmployees(),
    search = useSearchParams();
  const [filter, set] = useState(search.project ?? ''),
    [edit, setEdit] = useState('');
  const all = projects.data ?? [],
    visible = (list.data ?? []).filter((e) => !filter || e.projectId === filter);
  return (
    <V2Page title="Employees">
      <div className="mx-auto flex max-w-[60rem] flex-col gap-3 p-4 md:p-5">
        {list.isLoading || projects.isLoading ? (
          <SkeletonRows rows={4} />
        ) : list.isError || projects.isError ? (
          <ErrorState
            code="EMPLOYEES"
            message="Could not load employees."
            onRetry={() => {
              void list.refetch();
              void projects.refetch();
            }}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <select
                className="h-7 max-w-full rounded-r4 border border-line-2 bg-bg-input px-2 text-meta text-text-1"
                aria-label="Filter by project"
                disabled={!!edit}
                value={filter}
                onChange={(ev) => set(ev.target.value)}
              >
                <option value="">All projects</option>
                {all.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </select>
              <span className="ac-mono text-micro text-text-3">
                {visible.length} {visible.length === 1 ? 'employee' : 'employees'}
              </span>
              <Button className="ml-auto" variant="primary" size="sm" disabled={!!edit || !all.length} onClick={() => setEdit('new')}>
                Hire employee
              </Button>
            </div>
            {edit ? (
              <Profile projects={all} project={filter} e={visible.find((x) => x.id === edit)} close={() => setEdit('')} />
            ) : visible.length ? (
              visible.map((e) => (
                <Card
                  key={e.id}
                  e={e}
                  project={all.find((p) => p.id === e.projectId)?.name ?? ''}
                  edit={() => setEdit(e.id)}
                />
              ))
            ) : (
              <EmptyState
                title={all.length ? 'No employees yet.' : 'No projects yet.'}
                detail={
                  all.length
                    ? 'Hire an employee to monitor a service, report on a schedule or take ownership of tickets.'
                    : 'Add a project in Settings first.'
                }
              />
            )}
          </>
        )}
      </div>
    </V2Page>
  );
}
