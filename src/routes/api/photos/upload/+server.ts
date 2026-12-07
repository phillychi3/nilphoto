import type { RequestHandler } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.js';
import { photos, photoExif, albums, albumPhotos, storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import {
	getStorageForPhoto,
	generateStorageKey,
	getDefaultStorageConfig
} from '#lib/server/storage/index.js';
import { processImage, isValidImageType, MAX_FILE_SIZE } from '#lib/server/services/image.js';

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) {
		return Response.json({ error: '請先登入' }, { status: 401 });
	}

	if (locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限上傳' }, { status: 403 });
	}

	try {
		const formData = await request.formData();
		const file = formData.get('file') as File | null;
		const albumId = formData.get('albumId') as string | null;
		const requestedStorageConfigId = formData.get('storageConfigId');
		const title = formData.get('title') as string | null;
		const description = formData.get('description') as string | null;

		if (!file) {
			return Response.json({ error: '請選擇檔案' }, { status: 400 });
		}

		if (!isValidImageType(file.type)) {
			return Response.json({ error: '不支援的檔案格式' }, { status: 400 });
		}

		if (file.size > MAX_FILE_SIZE) {
			return Response.json({ error: '檔案大小超過限制 (最大 50MB)' }, { status: 400 });
		}

		// Validate album if provided
		if (albumId) {
			const album = await db.query.albums.findFirst({
				where: eq(albums.id, albumId)
			});

			if (!album) {
				return Response.json({ error: '相簿不存在' }, { status: 404 });
			}

			if (album.ownerId !== locals.user.id && locals.user.role !== 'admin') {
				return Response.json({ error: '沒有權限上傳到此相簿' }, { status: 403 });
			}
		}

		const selectedConfig =
			typeof requestedStorageConfigId === 'string' && requestedStorageConfigId
				? await db.query.storageConfigs.findFirst({
						where: eq(storageConfigs.id, requestedStorageConfigId)
					})
				: undefined;
		if (requestedStorageConfigId) {
			if (!selectedConfig) {
				return Response.json({ error: '指定的儲存設定不存在' }, { status: 400 });
			}
			if (selectedConfig.provider === 'github') {
				return Response.json({ error: '此儲存提供者尚未支援上傳' }, { status: 400 });
			}
			if (
				selectedConfig.provider === 'gdrive' &&
				!(selectedConfig.config as Record<string, string> | null)?.refreshToken
			) {
				return Response.json({ error: 'Google Drive 尚未授權，請先到設定頁授權' }, { status: 400 });
			}
		}

		const buffer = Buffer.from(await file.arrayBuffer());
		const { metadata, thumbnail, exif } = await processImage(buffer);

		const config = selectedConfig ?? (await getDefaultStorageConfig());
		const storageProvider = config?.provider ?? 'local';
		const storageConfigId = config?.id ?? null;
		const storage = await getStorageForPhoto({ storageProvider, storageConfigId });

		const originalKey = generateStorageKey(file.name, 'photos');
		const thumbnailKey = generateStorageKey(file.name, 'thumbnails');

		await Promise.all([
			storage.upload(originalKey, buffer, { contentType: file.type }),
			storage.upload(thumbnailKey, thumbnail.buffer, { contentType: 'image/jpeg' })
		]);

		const [newPhoto] = await db
			.insert(photos)
			.values({
				uploadedBy: locals.user.id,
				filename: originalKey.split('/').pop() || file.name,
				originalFilename: file.name,
				mimeType: file.type,
				size: file.size,
				storagePath: originalKey,
				thumbnailPath: thumbnailKey,
				storageProvider,
				storageConfigId,
				width: metadata.width,
				height: metadata.height,
				aspectRatio: metadata.aspectRatio,
				isHdr: metadata.isHdr,
				title: title || null,
				description: description || null,
				mediaType: 'photo'
			})
			.returning();

		// Link to album if provided
		if (albumId) {
			await db.insert(albumPhotos).values({
				albumId,
				photoId: newPhoto.id
			});
		}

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

		const [originalUrl, thumbnailUrl] = await Promise.all([
			storage.getUrl(originalKey),
			storage.getUrl(thumbnailKey)
		]);

		return Response.json({
			photo: {
				id: newPhoto.id,
				filename: newPhoto.filename,
				originalFilename: newPhoto.originalFilename,
				width: newPhoto.width,
				height: newPhoto.height,
				url: originalUrl,
				thumbnailUrl,
				exif: exif
					? {
							camera: exif.cameraModel
								? `${exif.cameraMake || ''} ${exif.cameraModel}`.trim()
								: null,
							lens: exif.lensModel,
							settings: exif.aperture
								? `f/${exif.aperture} ${exif.shutterSpeed || ''} ISO ${exif.iso || ''}`
								: null,
							takenAt: exif.takenAt?.toISOString()
						}
					: null
			}
		});
	} catch (error) {
		console.error('Upload error:', error);
		return Response.json({ error: '上傳失敗' }, { status: 500 });
	}
};
