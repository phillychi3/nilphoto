import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db/index.js';
import { photos } from '#lib/server/db/schema.js';
import { isValidImageType, MAX_FILE_SIZE } from '#lib/server/services/image.js';
import {
	finalizePhotoUpload,
	InvalidUploadImageError,
	resolveUploadTarget,
	UploadError,
	validateUploadAlbum
} from '#lib/server/services/photo-upload.js';

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) return Response.json({ error: '請先登入' }, { status: 401 });
	if (locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限上傳' }, { status: 403 });
	}

	try {
		const { key, storageConfigId, filename, contentType, albumId, title, description } =
			(await request.json().catch(() => null)) ?? {};
		if (typeof storageConfigId !== 'string' || !storageConfigId.trim()) {
			throw new UploadError(400, '請提供儲存設定 ID');
		}
		if (typeof key !== 'string' || !/^photos\/\d+-[a-z0-9]+\.[^/]+$/.test(key)) {
			throw new UploadError(400, '無效的上傳檔案路徑');
		}
		if (typeof filename !== 'string' || !filename.trim()) {
			throw new UploadError(400, '請提供檔案名稱');
		}
		if (typeof contentType !== 'string' || !isValidImageType(contentType)) {
			throw new UploadError(400, '不支援的檔案格式');
		}
		if ([albumId, title, description].some((value) => value != null && typeof value !== 'string')) {
			throw new UploadError(400, '照片資料格式無效');
		}

		const existing = await db.query.photos.findFirst({
			where: eq(photos.storagePath, key),
			columns: { id: true }
		});
		if (existing) throw new UploadError(409, '此檔案已完成上傳');
		await validateUploadAlbum(albumId, locals.user);

		const target = await resolveUploadTarget(storageConfigId);
		if (!target.storage.createUploadUrl) {
			throw new UploadError(400, '此儲存提供者不支援直接上傳');
		}
		const buffer = await target.storage.download(key).catch(() => {
			throw new UploadError(400, '找不到已上傳的檔案，請重新上傳');
		});

		try {
			if (buffer.length > MAX_FILE_SIZE) {
				throw new UploadError(400, '檔案大小超過限制 (最大 50MB)');
			}
			return Response.json(
				await finalizePhotoUpload({
					...target,
					userId: locals.user.id,
					originalKey: key,
					buffer,
					originalFilename: filename,
					mimeType: contentType,
					size: buffer.length,
					albumId,
					title,
					description,
					uploadOriginal: false
				})
			);
		} catch (error) {
			if (buffer.length > MAX_FILE_SIZE || error instanceof InvalidUploadImageError) {
				await target.storage.delete(key).catch((deleteError) => {
					console.error('刪除無效的上傳檔案失敗:', deleteError);
				});
			}
			throw error;
		}
	} catch (error) {
		if (error instanceof UploadError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		console.error('完成直接上傳失敗:', error);
		return Response.json({ error: '上傳失敗' }, { status: 500 });
	}
};
