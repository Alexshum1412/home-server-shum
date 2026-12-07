/**
 * A .zip written on the fly, file after file, with nothing kept in memory: «Скачать выбранные» of the photos and files.
 * Entries are stored, not compressed (photos and videos are compressed already). ZIP64 is used for large archives, so
 * a folder of videos bigger than 4 GB still opens in Windows, macOS and the «Файлы» app of an iPhone.
 */
import { createReadStream } from 'node:fs';
import type { Writable } from 'node:stream';
import { crc32 } from 'node:zlib';

export interface ZipItem {
  /** The name inside the archive (folders separated by «/»). */
  name: string;
  file: string;
  size: number;
  mtime: Date;
}

function dosTime(date: Date): { time: number; day: number } {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function write(out: Writable, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (out.write(chunk)) resolve();
    else {
      out.once('drain', resolve);
      out.once('error', reject);
    }
  });
}

export async function writeZip(
  out: Writable,
  items: readonly ZipItem[],
  signal?: AbortSignal,
): Promise<void> {
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    if (signal?.aborted) return;
    const name = Buffer.from(item.name, 'utf8');
    const { time, day } = dosTime(item.mtime);
    // The checksum is needed before the data in a stored entry without a descriptor: it is read once first.
    let crc = 0;
    for await (const chunk of createReadStream(item.file)) crc = crc32(chunk as Buffer, crc);
    const big = item.size >= 0xffffffff || offset >= 0xffffffff;
    const extra = Buffer.alloc(big ? 20 : 0);
    if (big) {
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(16, 2);
      extra.writeBigUInt64LE(BigInt(item.size), 4);
      extra.writeBigUInt64LE(BigInt(item.size), 12);
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(big ? 45 : 20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(big ? 0xffffffff : item.size, 18);
    local.writeUInt32LE(big ? 0xffffffff : item.size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    await write(out, Buffer.concat([local, name, extra]));
    for await (const chunk of createReadStream(item.file)) {
      if (signal?.aborted) return;
      await write(out, chunk as Buffer);
    }
    const cExtra = Buffer.alloc(big ? 28 : 0);
    if (big) {
      cExtra.writeUInt16LE(0x0001, 0);
      cExtra.writeUInt16LE(24, 2);
      cExtra.writeBigUInt64LE(BigInt(item.size), 4);
      cExtra.writeBigUInt64LE(BigInt(item.size), 12);
      cExtra.writeBigUInt64LE(BigInt(offset), 20);
    }
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(big ? 45 : 20, 4);
    head.writeUInt16LE(big ? 45 : 20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(day, 14);
    head.writeUInt32LE(crc >>> 0, 16);
    head.writeUInt32LE(big ? 0xffffffff : item.size, 20);
    head.writeUInt32LE(big ? 0xffffffff : item.size, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt16LE(cExtra.length, 30);
    head.writeUInt32LE(big ? 0xffffffff : offset, 42);
    central.push(Buffer.concat([head, name, cExtra]));
    offset += local.length + name.length + extra.length + item.size;
  }
  const dir = Buffer.concat(central);
  const dirOffset = offset;
  const zip64 = dirOffset >= 0xffffffff || items.length >= 0xffff;
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(items.length), 24);
    record.writeBigUInt64LE(BigInt(items.length), 32);
    record.writeBigUInt64LE(BigInt(dir.length), 40);
    record.writeBigUInt64LE(BigInt(dirOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(dirOffset + dir.length), 8);
    locator.writeUInt32LE(1, 16);
    await write(out, Buffer.concat([dir, record, locator]));
  } else {
    await write(out, dir);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : items.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : items.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : dir.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : dirOffset, 16);
  await write(out, end);
}
