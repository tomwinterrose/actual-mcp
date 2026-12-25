import { z } from 'zod';

/** Verify key type and visible budget scope before initializing the Actual client. */
export async function verifyAccess(server: URL, key: string, syncId: string): Promise<void> {
  if (server.protocol !== 'https:' || server.href !== server.origin + '/' || !key || !syncId) throw Error();
  const get = async (path: string): Promise<unknown> => {
    const response = await fetch(new URL(path, server), {
      headers: { 'X-ACTUAL-TOKEN': key },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error();
    return response.json();
  };
  z.object({
    status: z.literal('ok'),
    data: z.object({ validated: z.literal(true), loginMethod: z.literal('api-key') }),
  }).parse(await get('/account/validate'));
  z.object({
    status: z.literal('ok'),
    data: z.tuple([z.object({ groupId: z.literal(syncId), deleted: z.literal(0) })]),
  }).parse(await get('/sync/list-user-files'));
}
