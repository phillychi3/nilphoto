import type { RequestHandler } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.js';
import { backupSchedules, backups, photos, storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { maskStorageConfig } from '../mask-config';

// PUT /api/storage-configs/:id - Update a storage config
export const PUT: RequestHandler = async ({ params, request, locals }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限' }, { status: 403 });
	}

	const existing = await db.query.storageConfigs.findFirst({
		where: eq(storageConfigs.id, params.id!)
	});

	if (!existing) {
		return Response.json({ error: '儲存設定不存在' }, { status: 404 });
	}

	const { name, isDefault, config, provider } = await request.json();

	const updateData: Record<string, unknown> = {};
	const nextProvider = provider ?? existing.provider;
	const switchingDrive =
		nextProvider !== existing.provider &&
		(nextProvider === 'gdrive' || existing.provider === 'gdrive');
	if (switchingDrive) {
		if (!['s3', 'r2', 'gdrive'].includes(nextProvider)) {
			return Response.json({ error: '不支援的儲存提供者' }, { status: 400 });
		}
		updateData.provider = nextProvider;
	}

	if (name !== undefined) updateData.name = name;

	if (config !== undefined || switchingDrive) {
		// Merge config: preserve existing secrets if not provided
		const existingConfig = existing.config as Record<string, string>;
		const newConfig: Record<string, string> = switchingDrive ? {} : { ...existingConfig };

		for (const [key, value] of Object.entries((config ?? {}) as Record<string, string>)) {
			// Skip masked values
			if (typeof value === 'string' && value && !value.startsWith('***') && value !== '********') {
				newConfig[key] = value;
			}
		}
		if (
			nextProvider === 'gdrive' &&
			!['clientId', 'clientSecret', 'folderId'].every((key) => newConfig[key]?.trim())
		) {
			return Response.json(
				{ error: '缺少 Google Drive 用戶端 ID、用戶端密鑰或資料夾 ID' },
				{ status: 400 }
			);
		}
		if (
			switchingDrive &&
			nextProvider !== 'gdrive' &&
			(!newConfig.bucket ||
				!newConfig.accessKeyId ||
				!newConfig.secretAccessKey ||
				(nextProvider === 'r2' && !newConfig.endpoint))
		) {
			return Response.json({ error: '缺少 S3/R2 必要設定' }, { status: 400 });
		}
		updateData.config = newConfig;
	}

	if (isDefault !== undefined) {
		if (isDefault) {
			// Unset all other defaults
			await db.update(storageConfigs).set({ isDefault: false });
		}
		updateData.isDefault = isDefault;
	}

	const [updated] = await db
		.update(storageConfigs)
		.set(updateData)
		.where(eq(storageConfigs.id, params.id!))
		.returning();

	if (updated?.provider === 'gdrive') {
		updated.config = maskStorageConfig(updated.config as Record<string, string>);
	}
	return Response.json({ config: updated });
};

// DELETE /api/storage-configs/:id - Delete a storage config
export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限' }, { status: 403 });
	}

	const id = params.id!;
	return db.transaction(async (tx) => {
		const existing = await tx.query.storageConfigs.findFirst({
			where: eq(storageConfigs.id, id)
		});

		if (!existing) {
			return Response.json({ error: '儲存設定不存在' }, { status: 404 });
		}

		const photoCount = await tx.$count(photos, eq(photos.storageConfigId, id));
		if (photoCount > 0) {
			return Response.json(
				{ error: `仍有 ${photoCount} 張照片使用此儲存設定，無法刪除` },
				{ status: 409 }
			);
		}

		const backupCount = await tx.$count(backups, eq(backups.storageConfigId, id));
		if (backupCount > 0) {
			return Response.json(
				{ error: `仍有 ${backupCount} 筆備份使用此儲存設定，無法刪除` },
				{ status: 409 }
			);
		}

		const scheduleCount = await tx.$count(backupSchedules, eq(backupSchedules.storageConfigId, id));
		if (scheduleCount > 0) {
			return Response.json(
				{ error: `仍有 ${scheduleCount} 筆備份排程使用此儲存設定，無法刪除` },
				{ status: 409 }
			);
		}

		await tx.delete(storageConfigs).where(eq(storageConfigs.id, id));
		return Response.json({ success: true });
	});
};
