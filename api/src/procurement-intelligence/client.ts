import { type z } from '@erp/contract';
import type { Session } from '../executor.js';
import { ApiError } from '../errors.js';

export interface ProcurementConnection {
  url: string;
  key: string;
}
export async function compute<T extends z.ZodType>(
  service: ProcurementConnection | undefined,
  session: Session,
  path: string,
  result: T,
  body?: unknown,
): Promise<z.output<T>> {
  if (!service?.key || !service.url) throw new ApiError(503, 'procurement_unavailable');
  let response: Response;
  try {
    response = await fetch(new URL(path, service.url), {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
      headers: {
        'Content-Type': 'application/json',
        'X-PI-Key': service.key,
        'X-Company-Id': session.companyId,
        'X-User-Id': session.userId,
        'X-Device-Id': session.deviceId,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(503, 'procurement_unavailable');
  }
  if (response.status === 422) throw new ApiError(422, 'procurement_document_invalid');
  if (!response.ok) throw new ApiError(503, 'procurement_unavailable');
  const parsed = result.safeParse(await response.json());
  if (!parsed.success) throw new ApiError(502, 'procurement_invalid_response');
  return parsed.data;
}
