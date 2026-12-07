import type { RequestHandler } from '@sveltejs/kit';
import { isValidImageType, MAX_FILE_SIZE } from '#lib/server/services/image.js';
import {
	resolveUploadTarget,
	UploadError,
	validateUploadAlbum
} from '#lib/server/services/photo-upload.js';
import { generateStorageKey } from '#lib/server/storage/index.js';

export const POST: RequestHandler = async ({ request, locals, url }) => {
	if (!locals.user) return Response.json({ error: '請先登入' }, { status: 401 });
	if (locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限上傳' }, { status: 403 });
	}

	try {
		const { filename, contentType, size, storageConfigId, albumId } =
			(await request.json().catch(() => null)) ?? {};
		if (typeof filename !== 'string' || !filename.trim()) {
			throw new UploadError(400, '請提供檔案名稱');
		}
		if (typeof contentType !== 'string' || !isValidImageType(contentType)) {
			throw new UploadError(400, '不支援的檔案格式');
		}
		if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_SIZE) {
			throw new UploadError(400, '檔案大小必須大於 0 且不得超過 50MB');
		}
		if (storageConfigId != null && typeof storageConfigId !== 'string') {
			throw new UploadError(400, '指定的儲存設定不存在');
		}
		if (albumId != null && typeof albumId !== 'string') {
			throw new UploadError(400, '相簿 ID 格式無效');
		}
		await validateUploadAlbum(albumId, locals.user);

		const target = await resolveUploadTarget(storageConfigId);
		if (!target.storage.createUploadUrl) return Response.json({ mode: 'legacy' });

		const extension = filename.includes('.') ? filename.split('.').pop()! : '';
		const storageFilename = /^[a-z0-9]+$/i.test(extension)
			? filename
			: `${filename}.${contentType.split('/')[1]}`;
		const key = generateStorageKey(storageFilename, 'photos');
		const upload = await target.storage.createUploadUrl(key, {
			contentType,
			size,
			origin: url.origin
		});
		return Response.json(
			{ mode: 'direct', key, storageConfigId: target.storageConfigId, upload },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (error) {
		if (error instanceof UploadError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		console.error('建立直接上傳網址失敗:', error);
		return Response.json({ error: '建立上傳網址失敗' }, { status: 500 });
	}
};
