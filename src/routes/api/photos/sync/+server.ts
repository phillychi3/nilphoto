import type { RequestHandler } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.js';
import { photos, photoExif, storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import {
	getStorageForPhoto,
	getDefaultStorageConfig,
	getContentType
} from '#lib/server/storage/index.js';
import { processImage } from '#lib/server/services/image.js';

const IMAGE_EXTENSIONS = new Set([
	'jpg',
	'jpeg',
	'png',
	'gif',
	'webp',
	'avif',
	'heic',
	'heif',
	'tiff'
]);

function isImageKey(key: string): boolean {
	if (['thumbnails/', 'backups/', '_test_connection_'].some((prefix) => key.startsWith(prefix))) {
		return false;
	}
	const ext = key.split('.').pop()?.toLowerCase();
	return ext ? IMAGE_EXTENSIONS.has(ext) : false;
}

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return Response.json({ error: '需要管理員權限' }, { status: 403 });
	}

	const body = await request.json().catch(() => ({}));
	const {
		storageConfigId,
		prefix: rawPrefix,
		limit: rawLimit,
		exclude: rawExclude
	} = (body ?? {}) as {
		storageConfigId?: string;
		prefix?: unknown;
		limit?: unknown;
		exclude?: unknown;
	};
	// 前幾批已失敗的檔案，避免每一批都重試同一批壞檔
	const excluded = new Set(
		Array.isArray(rawExclude) ? rawExclude.filter((key) => typeof key === 'string') : []
	);
	const folder = typeof rawPrefix === 'string' ? rawPrefix.trim().replace(/^\/+/, '') : '';
	const prefix = folder && !folder.endsWith('/') ? `${folder}/` : folder;
	const limit =
		typeof rawLimit === 'number' && Number.isFinite(rawLimit)
			? Math.min(50, Math.max(1, Math.trunc(rawLimit)))
			: 10;

	try {
		const config = storageConfigId
			? await db.query.storageConfigs.findFirst({
					where: eq(storageConfigs.id, storageConfigId),
					columns: { id: true, provider: true }
				})
			: await getDefaultStorageConfig();
		if (storageConfigId && !config) {
			return Response.json({ error: '儲存設定不存在' }, { status: 404 });
		}
		const storageProvider = config?.provider ?? 'local';
		const resolvedConfigId = config?.id ?? null;
		const storage = await getStorageForPhoto({
			storageProvider,
			storageConfigId: resolvedConfigId
		});

		const allObjects = await storage.listObjects(prefix);
		const imageObjects = allObjects.filter((obj) => isImageKey(obj.key));

		const existingRows = await db
			.select({
				storagePath: photos.storagePath,
				thumbnailPath: photos.thumbnailPath,
				videoPreviewPath: photos.videoPreviewPath
			})
			.from(photos);
		const existingPaths = new Set(
			existingRows.flatMap(({ storagePath, thumbnailPath, videoPreviewPath }) => [
				storagePath,
				thumbnailPath,
				videoPreviewPath
			])
		);

		const unsynced = imageObjects.filter((obj) => !existingPaths.has(obj.key));
		const newObjects = unsynced.filter((obj) => !excluded.has(obj.key));

		const results = {
			total: imageObjects.length,
			alreadySynced: imageObjects.length - unsynced.length,
			added: 0,
			// 本批處理後還沒嘗試過的張數（失敗的會由前端排除，不再計入）
			remaining: newObjects.length,
			errors: 0,
			errorDetails: [] as string[],
			failedKeys: [] as string[]
		};

		for (const obj of newObjects.slice(0, limit)) {
			try {
				const buffer = await storage.download(obj.key);
				const { metadata, thumbnail, exif } = await processImage(buffer);

				const timestamp = Date.now();
				const random = Math.random().toString(36).substring(2, 8);
				const thumbnailKey = `thumbnails/${timestamp}-${random}.jpg`;
				await storage.upload(thumbnailKey, thumbnail.buffer, {
					contentType: 'image/jpeg'
				});

				const filename = obj.key.split('/').pop() || obj.key;
				const mimeType = getContentType(filename);

				const [newPhoto] = await db
					.insert(photos)
					.values({
						uploadedBy: locals.user.id,
						filename,
						originalFilename: filename,
						mimeType,
						size: obj.size,
						storagePath: obj.key,
						thumbnailPath: thumbnailKey,
						storageProvider,
						storageConfigId: resolvedConfigId,
						width: metadata.width,
						height: metadata.height,
						aspectRatio: metadata.aspectRatio,
						isHdr: metadata.isHdr,
						mediaType: 'photo'
					})
					.returning();

				if (exif) {
					await db.insert(photoExif).values({
						photoId: newPhoto.id,
						cameraMake: exif.cameraMake,
						cameraModel: exif.cameraModel,
						lensModel: exif.lensModel,
						aperture: exif.aperture,
						shutterSpeed: exif.shutterSpeed,
						iso: exif.iso,
						focalLength: exif.focalLength,
						focalLength35mm: exif.focalLength35mm,
						latitude: exif.latitude,
						longitude: exif.longitude,
						altitude: exif.altitude,
						takenAt: exif.takenAt,
						rawExif: exif.rawExif
					});
				}

				results.added++;
			} catch (err) {
				results.errors++;
				results.errorDetails.push(`${obj.key}: ${(err as Error).message}`);
				results.failedKeys.push(obj.key);
			}
			results.remaining--;
		}

		return Response.json({ success: true, results });
	} catch (err) {
		return Response.json({ error: `同步失敗: ${(err as Error).message}` }, { status: 500 });
	}
};
