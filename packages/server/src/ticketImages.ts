import { readAttachmentBytes, type WorkspaceContext } from '@weave-ai/core';
import { isAttachmentImageType, OcError, withMcpContent, type McpImageBlock, type TicketAttachment } from '@weave-ai/shared';

const RESPONSE_BYTES = 32 * 1024 * 1024;
const RPC_RESERVE = 4096; // JSON-RPC wrapper and request ID

/** Keep binary content out of both JSON representations of the ticket. */
export function ticketResponse(data: unknown, images: McpImageBlock[] = []) {
  const structuredContent = { ok: true, data };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }, ...images],
    structuredContent,
    isError: false,
  };
}

type Omission = { attachmentId: string; reason: 'budget' | 'unavailable' | 'not_selected' };

export function ticketImages<T extends { attachments: TicketAttachment[] }>(
  ctx: WorkspaceContext, result: T, selected?: string,
) {
  if (selected !== undefined) {
    const row = result.attachments.find(a => a.id === selected);
    if (!row) throw new OcError('not_found', 'Attachment not found on this ticket');
    if (!isAttachmentImageType(row.mediaType)) throw new OcError('validation', 'Selected attachment is not an image');
  }
  const candidates = result.attachments.filter(a => isAttachmentImageType(a.mediaType));
  if (!candidates.length) return result;

  // Reserve the longest possible omission for every image, including escaped text and structured JSON.
  const worst = candidates.map(a => ({ attachmentId: a.id, reason: 'not_selected' }));
  const envelope = ticketResponse({ ...result, imageOmissions: worst });
  let remaining = RESPONSE_BYTES - RPC_RESERVE - Buffer.byteLength(JSON.stringify(envelope));
  const images: McpImageBlock[] = [];
  const imageOmissions: Omission[] = [];
  for (const { id, mediaType, byteSize, storageKey } of candidates) {
    if (selected !== undefined && selected !== id) {
      imageOmissions.push({ attachmentId: id, reason: 'not_selected' });
      continue;
    }
    const block: McpImageBlock = { type: 'image', data: '', mimeType: mediaType };
    const cost = 1 + Buffer.byteLength(JSON.stringify(block)) + 4 * Math.ceil(byteSize / 3);
    if (cost > remaining) {
      imageOmissions.push({ attachmentId: id, reason: 'budget' });
      continue;
    }
    try {
      block.data = readAttachmentBytes(ctx, storageKey, byteSize).toString('base64');
      images.push(block);
      remaining -= cost;
    } catch {
      imageOmissions.push({ attachmentId: id, reason: 'unavailable' });
    }
  }
  const data = imageOmissions.length ? { ...result, imageOmissions } : result;
  return images.length ? withMcpContent(data, images) : data;
}
