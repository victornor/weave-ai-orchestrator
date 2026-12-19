import { constants, closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ATTACHMENT_MAX_OUTBOUND_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  detectAttachmentMediaType,
  OcError,
} from '@weave-ai/shared';
import { employee, flattenWakes } from '@weave-ai/core';
import type { ToolCtx } from './tools.js';

const filename = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[^.\\/\x00-\x1f\x7f][^\\/\x00-\x1f\x7f]*$/);
export const employeeFilesInput = z
  .object({
    body: z.string().trim().max(3800).default(''),
    files: z
      .array(
        z
          .object({
            filename: filename.describe('Simple filename including extension, without directory.'),
            text: z
              .string()
              .max(65536)
              .optional()
              .describe('UTF-8 contents. Omit to read exports/<filename> in your working directory.'),
          })
          .strict(),
      )
      .min(1)
      .max(ATTACHMENT_MAX_PER_MESSAGE),
    asDocuments: z.boolean().default(false),
  })
  .strict();

// Only direct children of the employee's exports directory. Check the opened
// descriptor as well so a swapped file or symlink cannot escape the directory.
function readExport(home: string, name: string) {
  const root = join(realpathSync(home), 'exports');
  const path = join(root, name);
  let fd: number | undefined;
  try {
    if (realpathSync(path) !== path) throw new Error();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform === 'linux' && realpathSync('/proc/self/fd/' + fd) !== path))
      throw new Error();
    if (stat.size > ATTACHMENT_MAX_OUTBOUND_FILE_BYTES) throw new OcError('validation', name + ' exceeds 10 MiB.');
    const data = Buffer.alloc(stat.size);
    for (let offset = 0; offset < data.length;) {
      const n = readSync(fd, data, offset, data.length - offset, offset);
      if (!n) throw new Error();
      offset += n;
    }
    return data;
  } catch (error) {
    if (error instanceof OcError) throw error;
    throw new OcError('validation', 'Finish writing exports/' + name + ' as a regular file. Links are not allowed.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function sendEmployeeFiles(ctx: ToolCtx, input: z.infer<typeof employeeFilesInput>) {
  const { ctx: workspace, services } = ctx.ws;
  const { agentId, runId } = ctx.claims;
  const e = employee(workspace, agentId);
  const run = services.runs.get(runId);
  if (e.state !== 'active' || run.agentId !== e.id || run.status !== 'running')
    throw new OcError('forbidden', 'File replies require your active employee turn.');
  const wakes = services.wake.listForAgent(agentId, ['claimed']).filter((w) => run.wakeupIds.includes(w.id));
  const flat = flattenWakes(wakes);
  if (!flat.some((w) => w.payload.threadId === e.threadId && (w.source === 'human_message' || w.payload.assignmentId)))
    throw new OcError('forbidden', 'Reply to an employee conversation or scheduled assignment.');
  if (services.threads.hasOutboundForRun(e.threadId, runId))
    throw new OcError('conflict', 'This turn has already sent a reply.');
  const targets = flat.filter((w) => w.source === 'human_message').map((w) => w.payload.messageId);
  const home = services.workers.get(agentId).homePath;
  const attachments = input.files.map(({ filename, text }) => {
    const bytes = text === undefined ? readExport(home, filename) : Buffer.from(text);
    if (!bytes.length) throw new OcError('validation', filename + ' is empty.');
    return { filename, bytes, mediaType: detectAttachmentMediaType({ filename, bytes }) };
  });
  const reply = await services.threads.outbound(ctx.actor, e.threadId, input.body, {
    runId,
    defaultReplyToMessageIds: targets.filter((id): id is string => typeof id === 'string'),
    attachments,
    asDocuments: input.asDocuments,
  });
  return { messageId: reply.id, telegram: e.botId ? 'queued' : 'disconnected', files: attachments.map((a) => a.filename) };
}
