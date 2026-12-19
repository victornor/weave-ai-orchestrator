import { z } from 'zod';

export const EmployeeProfile = z.object({
  name: z.string().trim().min(1).max(64),
  position: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(8000),
  personality: z.string().max(1000).default(''),
  owner: z
    .string()
    .regex(/^(?:[1-9]\d{0,15})?$/)
    .default(''),
  group: z
    .string()
    .regex(/^(?:-\d{1,16})?$/)
    .default(''),
  tickets: z.enum(['observe', 'file', 'delegate']).default('file'),
  manageDuties: z.boolean().default(true),
  timezone: z.string().min(1).default('UTC'),
});
export type EmployeeProfile = z.infer<typeof EmployeeProfile>;
export const DutySpec = z.object({
  instruction: z.string().trim().min(1).max(4000),
  cadence: z.enum(['interval', 'daily', 'weekly', 'monthly', 'weekdays', 'once', 'landing', 'webhook']),
  minutes: z.number().int().min(1).max(525600).default(60),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('09:00'),
  day: z.number().int().min(1).max(31).default(1),
  enabled: z.boolean().default(true),
  at: z.string().datetime().optional(),
  script: z.string().max(100).optional(),
  jsonPath: z.string().max(160).optional(),
  compare: z.enum(['exit', 'gt', 'lt', 'eq', 'neq']).optional(),
  threshold: z.number().finite().optional(),
  sustain: z.number().int().min(0).max(525600).optional(),
  escalate: z.number().int().min(0).max(525600).optional(),
  cooldown: z.number().int().min(0).max(525600).optional(),
  investigate: z.boolean().optional(),
  watchedOnly: z.boolean().optional(),
  probe: z.string().max(2048).default(''),
});
export type DutySpec = z.infer<typeof DutySpec>;
export interface EmployeeDuty {
  id: string;
  spec: DutySpec;
  nextAt: string | null;
  lastAt: string | null;
  outcome: string | null;
  lastResult?: string | null;
  health: string | null;
  failedSince?: string | null;
  lastAlert?: string | null;
  since?: string | null;
  revision?: string | null;
}
export interface Employee {
  id: string;
  roleId: string;
  projectId: string;
  threadId: string;
  profile: EmployeeProfile;
  playbook: string;
  state: 'active' | 'paused' | 'retired';
  username: string | null;
  botId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  cursor: number | null;
}
export interface EmployeeAssignment {
  id: string;
  dutyId: string | null;
  task: string;
  status: string;
  wakeId: string | null;
  createdAt: string;
  evidence: string | null;
}
export interface EmployeeIncident {
  id: string;
  dutyId: string;
  summary: string;
  openedAt: string;
  alertedAt: string | null;
  escalatedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
}
export interface EmployeeAsset {
  id: string;
  name: string;
  revision: string;
  approved: string | null;
  updatedAt: string;
  content: string;
}
export interface EmployeeTicketDraft {
  title: string;
  description: string;
  priority: import('./enums.js').TicketPriority;
  kind: import('./enums.js').TicketKind;
  assigneeRoleId?: string | null;
  workerModelId?: string | null;
}
export interface EmployeeTicketProposal {
  id: string;
  employeeId: string;
  question: string;
  draft: EmployeeTicketDraft;
  createdAt: string;
  expiresAt: string;
}
export interface EmployeeView extends Employee {
  employeeModel?: import('./config.js').ModelSetting | null;
  mcpServers: string[];
  workerModelId: string | null;
  status: string;
  ticketId: string | null;
  duties: EmployeeDuty[];
  assets: Omit<EmployeeAsset, 'content'>[];
  incidents: EmployeeIncident[];
  queue: EmployeeAssignment[];
  pending: number;
  proposals: EmployeeTicketProposal[];
  watches: string[];
  events: { id: string; createdAt: string; summary: string }[];
  tickets: { id: string; identifier: string; title: string; status: string }[];
}
