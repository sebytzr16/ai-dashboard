import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterEvent, ConnectionOptions } from '@aidash/contracts';

export const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

const tempDirs: string[] = [];

export async function makeHome(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `aidash-${prefix}-`));
  tempDirs.push(directory);
  return directory;
}

export async function cleanupTempDirs(): Promise<void> {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

export async function copyFixture(home: string, targetRelativePath: string, fixtureRelativePath: string): Promise<string> {
  const target = join(home, targetRelativePath);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(FIXTURES, fixtureRelativePath), target);
  return target;
}

export async function ensureFile(filePath: string): Promise<string> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, '', 'utf8');
  return filePath;
}

export interface TestConnection {
  options: ConnectionOptions;
  controller: AbortController;
}

export function makeConnection(
  overrides: Partial<ConnectionOptions> & { startedAt: string },
): TestConnection {
  const controller = new AbortController();
  const { startedAt, ...rest } = overrides;
  const options: ConnectionOptions = {
    connectionId: 'conn-test',
    workSessionId: 'ws-test',
    boundary: { startedAt, sourceCursor: null },
    captureContent: false,
    signal: controller.signal,
    ...rest,
  };
  return { options, controller };
}

export function eventsOfType<K extends AdapterEvent['type']>(
  events: readonly AdapterEvent[],
  type: K,
): Array<Extract<AdapterEvent, { type: K }>> {
  return events.filter((event): event is Extract<AdapterEvent, { type: K }> => event.type === type);
}

export function jsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}
