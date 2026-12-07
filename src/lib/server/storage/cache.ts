import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { STORAGE_CACHE_DIR, STORAGE_CACHE_MAX_MB } from '$app/env/private';

const isVercel = process.env.VERCEL !== undefined;
const cacheDir = STORAGE_CACHE_DIR || (isVercel ? join(tmpdir(), 'nilphoto-cache') : 'data/cache');
const configuredMaxMb = STORAGE_CACHE_MAX_MB.trim() ? Number(STORAGE_CACHE_MAX_MB) : NaN;
const defaultMaxMb = isVercel ? 256 : 2048;
const maxMb =
	Number.isFinite(configuredMaxMb) && configuredMaxMb >= 0 ? configuredMaxMb : defaultMaxMb;
const maxBytes = maxMb * 1024 * 1024;
const unsafeExtension = /[/\\<>:"|?*\p{Cc}]/u;
const cacheFilename = /^[a-f\d]{64}(\.[^.]+)?$/;

const pendingDownloads = new Map<string, Promise<Buffer>>();
let totalSize = 0;
let initialization: Promise<void> | undefined;
let mutations = Promise.resolve();

function cachePath(key: string) {
	const hash = createHash('sha256').update(key).digest('hex');
	const ext = extname(key);
	const suffix = ext.length > 1 && !ext.endsWith(' ') && !unsafeExtension.test(ext) ? ext : '';
	return join(cacheDir, hash.slice(0, 2), hash + suffix);
}

function ignoreMissing(error: unknown) {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

async function listDirectory(path: string) {
	return (await readdir(path, { withFileTypes: true }).catch(ignoreMissing)) ?? [];
}

async function scanCache(cleanupTemporaryFiles = false) {
	const files: { path: string; size: number; mtimeMs: number }[] = [];
	for (const shard of await listDirectory(cacheDir)) {
		if (!shard.isDirectory() || !/^[a-f\d]{2}$/.test(shard.name)) continue;

		const dir = join(cacheDir, shard.name);
		for (const entry of await listDirectory(dir)) {
			if (!entry.isFile()) continue;

			const path = join(dir, entry.name);
			if (cacheFilename.test(entry.name)) {
				const info = await stat(path).catch(ignoreMissing);
				if (info) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
			} else if (cleanupTemporaryFiles && entry.name.endsWith('.tmp')) {
				await rm(path, { force: true });
			}
		}
	}
	return files;
}

function initialize() {
	initialization ??= scanCache(true)
		.then((files) => {
			totalSize = files.reduce((sum, file) => sum + file.size, 0);
		})
		.catch((error) => {
			initialization = undefined;
			throw error;
		});
	return initialization;
}

// 依序執行寫入與刪除，避免容量統計或淘汰互相干擾。
function mutate(operation: () => Promise<void>) {
	const result = mutations.then(operation);
	mutations = result.catch(() => {});
	return result;
}

async function prune() {
	const files = await scanCache();
	files.sort((a, b) => a.mtimeMs - b.mtimeMs);
	for (const file of files) {
		if (totalSize <= maxBytes * 0.9) break;
		await rm(file.path, { force: true });
		totalSize -= file.size;
	}
}

async function writeCached(key: string, data: Buffer) {
	await initialize();
	const path = cachePath(key);
	await mkdir(dirname(path), { recursive: true });
	const previous = await stat(path).catch(ignoreMissing);
	const tempPath = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(tempPath, data);
		await rename(tempPath, path);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => {});
		throw error;
	}
	totalSize += data.length - (previous?.size ?? 0);
	if (totalSize > maxBytes) await prune();
}

export async function getCached(key: string): Promise<Buffer | null> {
	if (maxBytes === 0) return null;

	try {
		await initialize();
		const path = cachePath(key);
		const data = await readFile(path);
		const now = new Date();
		await utimes(path, now, now).catch(() => {});
		return data;
	} catch {
		return null;
	}
}

export function getOrFetch(key: string, fetcher: () => Promise<Buffer>): Promise<Buffer> {
	const pending = pendingDownloads.get(key);
	if (pending) return pending;

	const download = getCached(key)
		.then(async (cached) => {
			if (cached) return cached;
			const data = await fetcher();
			if (maxBytes > 0 && data.length <= maxBytes / 4) {
				await mutate(async () => {
					// 照片刪除時會移除下載紀錄，避免進行中的下載重新寫入快取。
					if (pendingDownloads.get(key) === download) await writeCached(key, data);
				}).catch((error) => console.error('無法寫入儲存快取：', error));
			}
			return data;
		})
		.finally(() => {
			if (pendingDownloads.get(key) === download) pendingDownloads.delete(key);
		});
	pendingDownloads.set(key, download);
	return download;
}

export async function evictCached(key: string): Promise<void> {
	if (maxBytes === 0) return;

	pendingDownloads.delete(key);
	await mutate(async () => {
		await initialize();
		const path = cachePath(key);
		const info = await stat(path).catch(ignoreMissing);
		if (!info) return;
		await rm(path, { force: true });
		totalSize -= info.size;
	});
}
