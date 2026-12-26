/** The record of an adoption (src/kitchen/adopt.ts): what a run that was cut had begun, and what a finished one took over. */
import fs from 'node:fs';
import path from 'node:path';
import { KitchenError } from './errors.js';

/** `copied`: the conversation is in `.adopt`, compared; what follows only goes forward. `adopted`: done. */
export interface AdoptRecord { schema: 'connectome.kitchen-adopt/v1'; state: 'copied' | 'adopted'; data: string; memory: string; session: string; from: string; to: string; }

export const recordFile = (keep: string): string => path.join(keep, 'adopt.json');
export const refuse = (msg: string): never => { throw new KitchenError('E_ADOPT', msg); };

export function adoptRecord(keep: string): AdoptRecord | null {
  if (!fs.lstatSync(recordFile(keep), { throwIfNoEntry: false })) return null;
  let value: AdoptRecord | undefined;
  try { value = JSON.parse(fs.readFileSync(recordFile(keep), 'utf8')) as AdoptRecord; } catch { /* said below */ }
  return value?.schema === 'connectome.kitchen-adopt/v1' ? value : refuse('the record ' + recordFile(keep) + ' cannot be read');
}

/** Whether an adoption was cut after its copy: until it is finished, memory and conversation may not belong together. */
export const adoptionPending = (keep: string): boolean => adoptRecord(keep)?.state === 'copied';
