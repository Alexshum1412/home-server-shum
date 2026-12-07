/**
 * The disks of the server as one place. Every family folder («Files», «Photos», «Media», the comics) may exist on each
 * disk under the same path after the drive letter: C:\FamilyData\Media and D:\FamilyData\Media are one «Медиатека».
 * Reading shows the union, writing picks the disk with the most free room. A disk is part of the pool when it has a
 * «FamilyData» folder; the backup stick («reserve») and small sticks are never part of it. FAMILY_DISKS=C:;D:;E: sets
 * the list by hand (for example to add a new, still empty disk).
 */
import { existsSync, statfsSync } from 'node:fs';
import path from 'node:path';

const STICK_BYTES = 64 * 1024 ** 3;

function driveOf(p: string): string {
  return path
    .parse(path.resolve(p))
    .root.replace(/[\\/]+$/, '')
    .toUpperCase();
}

/** The drives of the pool, e.g. ['C:', 'D:']. */
export function poolDrives(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32') return [];
  const manual = env.FAMILY_DISKS?.trim();
  if (manual) {
    return manual
      .split(/[;,\s]+/)
      .map((d) =>
        d
          .trim()
          .toUpperCase()
          .replace(/[\\/]+$/, ''),
      )
      .filter((d) => /^[A-Z]:$/.test(d));
  }
  const found: string[] = [];
  for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try {
      if (!existsSync(path.join(root, 'FamilyData'))) continue;
      const info = statfsSync(root);
      // a stick (the backup «reserve» one, a boot stick) is not where the family library lives
      if (Number(info.blocks) * Number(info.bsize) < STICK_BYTES) continue;
      found.push(`${letter}:`);
    } catch {
      // not ready
    }
  }
  return found;
}

/** The same folder on the other drives of the pool: «C:\FamilyData\Media» → [«D:\FamilyData\Media»]. */
export function otherBases(primary: string, drives: readonly string[]): string[] {
  const own = driveOf(primary);
  if (!drives.includes(own)) return [];
  const rest = path.resolve(primary).slice(own.length);
  // only the family folders are pooled: any other path (a test folder, the portal's own data) stays where it is
  if (!/^[\\/]FamilyData([\\/]|$)/i.test(rest)) return [];
  return drives.filter((d) => d !== own).map((d) => `${d}${rest}`);
}

/**
 * The folder `dir` on the drive of the pool with the most free room (made there when missing). Used by the downloads:
 * a film goes wherever there is room, the library shows it in the same place.
 */
export async function roomiestDir(
  dir: string,
  drives: readonly string[],
  freeBytes: (dir: string) => Promise<number | null>,
): Promise<string> {
  const candidates = [path.resolve(dir), ...otherBases(dir, drives)];
  if (candidates.length === 1) return candidates[0] as string;
  let best = candidates[0] as string;
  let bestFree = -1;
  for (const candidate of candidates) {
    if (!existsSync(path.parse(candidate).root)) continue;
    const free = (await freeBytes(path.parse(candidate).root).catch(() => null)) ?? 0;
    if (free > bestFree) {
      best = candidate;
      bestFree = free;
    }
  }
  return best;
}
