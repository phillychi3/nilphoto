import { db } from '#lib/server/db/index.js';
import { storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { S3Adapter } from './adapters/s3';
import { LocalAdapter } from './adapters/local';
import { GoogleDriveAdapter } from './adapters/gdrive';
import type { StorageAdapter, StorageProvider } from './types';

export type {
	StorageAdapter,
	StorageObject,
	UploadOptions,
	UploadResult,
	UrlOptions,
	S3Config,
	GoogleDriveConfig,
	StorageProvider,
	LocalConfig
} from './types';

export { S3Adapter } from './adapters/s3';
export { LocalAdapter } from './adapters/local';
export { GoogleDriveAdapter } from './adapters/gdrive';

/**
 * 取得儲存服務
 * @param configId - 指定的儲存設定 ID，如果不指定則使用預設設定
 * @returns StorageAdapter 實例
 */
export async function getStorage(configId?: string): Promise<StorageAdapter> {
	const config = configId
		? await db.query.storageConfigs.findFirst({
				where: eq(storageConfigs.id, configId)
			})
		: await db.query.storageConfigs.findFirst({
				where: eq(storageConfigs.isDefault, true)
			});

	return createAdapter(config);
}

function createAdapter(config?: typeof storageConfigs.$inferSelect): StorageAdapter {
	const settings = (config?.config ?? {}) as Record<string, string>;

	switch (config?.provider) {
		case 's3':
		case 'r2':
			return new S3Adapter({
				bucket: settings.bucket,
				region: settings.region,
				endpoint: settings.endpoint,
				accessKeyId: settings.accessKeyId,
				secretAccessKey: settings.secretAccessKey,
				publicUrl: settings.publicUrl
			});

		case 'gdrive':
			return new GoogleDriveAdapter({
				clientId: settings.clientId,
				clientSecret: settings.clientSecret,
				refreshToken: settings.refreshToken,
				folderId: settings.folderId
			});

		case 'github':
			throw new Error('GitHub adapter not implemented yet');

		default:
			return new LocalAdapter({
				basePath: 'data/uploads',
				baseUrl: '/uploads'
			});
	}
}

/**
 * 取得目前預設的儲存設定 ID 和提供者
 */
export async function getDefaultStorageConfig(): Promise<{
	id: string;
	provider: StorageProvider;
} | null> {
	const config = await db.query.storageConfigs.findFirst({
		where: eq(storageConfigs.isDefault, true),
		columns: { id: true, provider: true }
	});
	return config ?? null;
}

type PhotoStorage = { storageProvider: string; storageConfigId: string | null };

async function loadPhotoStorage({ storageProvider, storageConfigId }: PhotoStorage) {
	if (storageProvider === 'local') return createAdapter();
	if (storageConfigId === null) return getStorage();

	const config = await db.query.storageConfigs.findFirst({
		where: eq(storageConfigs.id, storageConfigId)
	});
	if (!config) throw new Error('照片的儲存設定已被刪除');
	return createAdapter(config);
}

// 相簿會並行解析網址，同一個快取內共用尚未完成的查詢。
const pendingAdapters = new WeakMap<
	Map<string, StorageAdapter>,
	Map<string, Promise<StorageAdapter>>
>();

export async function getStorageForPhoto(
	photo: PhotoStorage,
	cache?: Map<string, StorageAdapter>
): Promise<StorageAdapter> {
	if (!cache) return loadPhotoStorage(photo);

	const key =
		photo.storageProvider === 'local' ? '__local__' : (photo.storageConfigId ?? '__default__');
	const cached = cache.get(key);
	if (cached) return cached;

	let pending = pendingAdapters.get(cache);
	if (!pending) {
		pending = new Map();
		pendingAdapters.set(cache, pending);
	}
	const existing = pending.get(key);
	if (existing) return existing;

	const adapter = loadPhotoStorage(photo);
	pending.set(key, adapter);
	try {
		const storage = await adapter;
		cache.set(key, storage);
		return storage;
	} finally {
		pending.delete(key);
	}
}

/**
 * 生成唯一的檔案 key
 * @param originalFilename - 原始檔案名稱
 * @param prefix - 路徑前綴 (例如 'photos', 'thumbnails')
 */
export function generateStorageKey(originalFilename: string, prefix = 'uploads'): string {
	const timestamp = Date.now();
	const random = Math.random().toString(36).substring(2, 8);
	const ext = originalFilename.split('.').pop() || '';
	return `${prefix}/${timestamp}-${random}.${ext}`;
}

/**
 * 解析照片的實際 URL
 * 若儲存提供者為 S3/R2，則透過儲存服務取得直連連結（若設定了 publicUrl 則為直連，否則為簽名 URL）
 * 否則回傳本地代理路徑 /uploads/...
 */
export async function resolvePhotoUrls(
	photo: PhotoStorage & { storagePath: string; thumbnailPath: string | null },
	cache?: Map<string, StorageAdapter>
): Promise<{ url: string; thumbnailUrl: string | null }> {
	const { storagePath, thumbnailPath, storageProvider } = photo;
	if (storageProvider === 's3' || storageProvider === 'r2') {
		const storage = await getStorageForPhoto(photo, cache);
		const [url, thumbnailUrl] = await Promise.all([
			storage.getUrl(storagePath),
			thumbnailPath ? storage.getUrl(thumbnailPath) : Promise.resolve(null)
		]);
		return { url, thumbnailUrl };
	}

	return {
		url: `/uploads/${storagePath}`,
		thumbnailUrl: thumbnailPath ? `/uploads/${thumbnailPath}` : null
	};
}

/**
 * 根據檔案副檔名取得 MIME type
 */
export function getContentType(filename: string): string {
	const ext = filename.split('.').pop()?.toLowerCase();
	const mimeTypes: Record<string, string> = {
		// 圖片
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		png: 'image/png',
		gif: 'image/gif',
		webp: 'image/webp',
		avif: 'image/avif',
		heic: 'image/heic',
		heif: 'image/heif',
		// 影片
		mp4: 'video/mp4',
		webm: 'video/webm',
		mov: 'video/quicktime',
		avi: 'video/x-msvideo'
	};
	return mimeTypes[ext || ''] || 'application/octet-stream';
}
