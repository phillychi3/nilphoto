import type { RequestHandler } from '@sveltejs/kit';
import { generateStorageKey } from '#lib/server/storage/index.js';
import { isValidImageType, MAX_FILE_SIZE } from '#lib/server/services/image.js';
import {
	finalizePhotoUpload,
	resolveUploadTarget,
	UploadError,
	validateUploadAlbum
} from '#lib/server/services/photo-upload.js';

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

		await validateUploadAlbum(albumId, locals.user);
		if (requestedStorageConfigId !== null && typeof requestedStorageConfigId !== 'string') {
			throw new UploadError(400, '指定的儲存設定不存在');
		}
		const target = await resolveUploadTarget(requestedStorageConfigId);
		const buffer = Buffer.from(await file.arrayBuffer());

		return Response.json(
			await finalizePhotoUpload({
				...target,
				userId: locals.user.id,
				originalKey: generateStorageKey(file.name, 'photos'),
				buffer,
				originalFilename: file.name,
				mimeType: file.type,
				size: file.size,
				albumId,
				title,
				description,
				uploadOriginal: true
			})
		);
	} catch (error) {
		if (error instanceof UploadError) {
			return Response.json({ error: error.message }, { status: error.status });
		}
		console.error('上傳失敗:', error);
		return Response.json({ error: '上傳失敗' }, { status: 500 });
	}
};
