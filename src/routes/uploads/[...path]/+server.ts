import { error, type RequestHandler } from '@sveltejs/kit';
import { createHash } from 'node:crypto';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { db } from '#lib/server/db/index.js';
import { photos } from '#lib/server/db/schema.js';
import { getStorage, getStorageForPhoto } from '#lib/server/storage/index.js';
import { getOrFetch } from '#lib/server/storage/cache.js';
import { bufferToStream } from '#lib/server/storage/stream.js';
import { eq, or } from 'drizzle-orm';

const MIME_TYPES: Record<string, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	heic: 'image/heic',
	heif: 'image/heif',
	svg: 'image/svg+xml',
	mp4: 'video/mp4',
	webm: 'video/webm'
};

export const GET: RequestHandler = async ({ params, request }) => {
	const filePath = params.path;

	if (!filePath || filePath.includes('..')) {
		throw error(400, '無效的檔案路徑');
	}

	const etag = `"${createHash('sha256').update(filePath).digest('hex').slice(0, 16)}"`;
	const headers = { ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable' };
	const ifNoneMatch = request.headers.get('If-None-Match');
	if (ifNoneMatch?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) {
		return new Response(null, { status: 304, headers });
	}

	const fullPath = join('data/uploads', filePath);
	const ext = filePath.split('.').pop()?.toLowerCase() || '';
	const contentType = MIME_TYPES[ext] || 'application/octet-stream';

	// 嘗試從本地讀取
	try {
		const data = await readFile(fullPath);

		return new Response(bufferToStream(data), {
			headers: {
				...headers,
				'Content-Type': contentType,
				'Content-Length': String(data.length)
			}
		});
	} catch {
		// 本地找不到，依照片的儲存設定下載並代理。
	}

	try {
		const data = await getOrFetch(filePath, async () => {
			const photo = await db.query.photos.findFirst({
				where: or(
					eq(photos.storagePath, filePath),
					eq(photos.thumbnailPath, filePath),
					eq(photos.videoPreviewPath, filePath)
				),
				columns: { storageProvider: true, storageConfigId: true }
			});
			const storage = photo ? await getStorageForPhoto(photo) : await getStorage();
			return storage.download(filePath);
		});

		return new Response(bufferToStream(data), {
			headers: {
				...headers,
				'Content-Type': contentType,
				'Content-Length': String(data.length)
			}
		});
	} catch {
		// 遠端也找不到
	}

	throw error(404, '找不到檔案');
};
