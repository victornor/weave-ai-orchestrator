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
  tickets: z.enum(['observe', 'file', 'delegate', 'implement']).default('implement'),
  manageDuties: z.boolean().default(true),
  timezone: z.string().min(1).default('UTC'),
});
export type EmployeeProfile = z.infer<typeof EmployeeProfile>;
export const DutySpec = z.object({
  instruction: z.string().trim().min(1).max(4000),
  cadence: z.enum(['interval', 'daily', 'weekly', 'monthly']),
  minutes: z.number().int().min(5).max(525600).default(60),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('09:00'),
  day: z.number().int().min(1).max(31).default(1),
  enabled: z.boolean().default(true),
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
export interface EmployeeView extends Employee {
  employeeModel?: import('./config.js').ModelSetting | null;
  mcpServers: string[];
  workerModelId: string | null;
  status: string;
  ticketId: string | null;
  duties: EmployeeDuty[];
  events: { id: string; createdAt: string; summary: string }[];
  tickets: { id: string; identifier: string; title: string; status: string }[];
}
