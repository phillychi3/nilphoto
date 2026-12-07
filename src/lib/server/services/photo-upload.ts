import { db } from '#lib/server/db/index.js';
import { photos, photoExif, albums, albumPhotos, storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import {
	getStorageForPhoto,
	generateStorageKey,
	getDefaultStorageConfig,
	type StorageAdapter,
	type StorageProvider
} from '#lib/server/storage/index.js';
import { processImage } from './image.js';

export class UploadError extends Error {
	constructor(
		public readonly status: number,
		message: string
	) {
		super(message);
	}
}

export class InvalidUploadImageError extends UploadError {
	constructor(cause: unknown) {
		super(400, '檔案不是有效的圖片');
		this.cause = cause;
	}
}

export async function validateUploadAlbum(
	albumId: string | null | undefined,
	user: { id: string; role: string }
) {
	if (albumId) {
		const album = await db.query.albums.findFirst({
			where: eq(albums.id, albumId)
		});

		if (!album) {
			throw new UploadError(404, '相簿不存在');
		}

		if (album.ownerId !== user.id && user.role !== 'admin') {
			throw new UploadError(403, '沒有權限上傳到此相簿');
		}
	}
}

export async function resolveUploadTarget(requestedConfigId?: string | null) {
	const selectedConfig =
		typeof requestedConfigId === 'string' && requestedConfigId
			? await db.query.storageConfigs.findFirst({
					where: eq(storageConfigs.id, requestedConfigId)
				})
			: undefined;
	if (requestedConfigId) {
		if (!selectedConfig) {
			throw new UploadError(400, '指定的儲存設定不存在');
		}
		if (selectedConfig.provider === 'github') {
			throw new UploadError(400, '此儲存提供者尚未支援上傳');
		}
		if (
			selectedConfig.provider === 'gdrive' &&
			!(selectedConfig.config as Record<string, string> | null)?.refreshToken
		) {
			throw new UploadError(400, 'Google Drive 尚未授權，請先到設定頁授權');
		}
	}

	const config = selectedConfig ?? (await getDefaultStorageConfig());
	const storageProvider = config?.provider ?? 'local';
	const storageConfigId = config?.id ?? null;
	const storage = await getStorageForPhoto({ storageProvider, storageConfigId });
	return { storageProvider, storageConfigId, storage };
}

interface FinalizePhotoUploadOptions {
	userId: string;
	storage: StorageAdapter;
	storageProvider: StorageProvider;
	storageConfigId: string | null;
	originalKey: string;
	buffer: Buffer;
	originalFilename: string;
	mimeType: string;
	size: number;
	albumId?: string | null;
	title?: string | null;
	description?: string | null;
	uploadOriginal: boolean;
}

export async function finalizePhotoUpload({
	userId,
	storage,
	storageProvider,
	storageConfigId,
	originalKey,
	buffer,
	originalFilename,
	mimeType,
	size,
	albumId,
	title,
	description,
	uploadOriginal
}: FinalizePhotoUploadOptions) {
	const { metadata, thumbnail, exif } = await processImage(buffer).catch((error) => {
		if (uploadOriginal) throw error;
		throw new InvalidUploadImageError(error);
	});

	const thumbnailKey = generateStorageKey(
		uploadOriginal ? originalFilename : 'thumbnail.jpg',
		'thumbnails'
	);

	await Promise.all([
		storage.upload(thumbnailKey, thumbnail.buffer, { contentType: 'image/jpeg' }),
		uploadOriginal ? storage.upload(originalKey, buffer, { contentType: mimeType }) : undefined
	]);

	const [originalUrl, thumbnailUrl] = await Promise.all([
		storage.getUrl(originalKey),
		storage.getUrl(thumbnailKey)
	]);

	const newPhoto = await db.transaction(async (tx) => {
		if (!uploadOriginal) {
			const existing = await tx.query.photos.findFirst({
				where: eq(photos.storagePath, originalKey),
				columns: { id: true }
			});
			if (existing) throw new UploadError(409, '此檔案已完成上傳');
		}

		const [newPhoto] = await tx
			.insert(photos)
			.values({
				uploadedBy: userId,
				filename: originalKey.split('/').pop() || originalFilename,
				originalFilename,
				mimeType,
				size,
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

		if (albumId) {
			await tx.insert(albumPhotos).values({
				albumId,
				photoId: newPhoto.id
			});
		}

		if (exif) {
			await tx.insert(photoExif).values({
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
		return newPhoto;
	});

	return {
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
						camera: exif.cameraModel ? `${exif.cameraMake || ''} ${exif.cameraModel}`.trim() : null,
						lens: exif.lensModel,
						settings: exif.aperture
							? `f/${exif.aperture} ${exif.shutterSpeed || ''} ISO ${exif.iso || ''}`
							: null,
						takenAt: exif.takenAt?.toISOString()
					}
				: null
		}
	};
}
