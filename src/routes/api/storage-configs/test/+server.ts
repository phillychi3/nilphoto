import type { RequestHandler } from '@sveltejs/kit';
import { db } from '#lib/server/db/index.js';
import { storageConfigs } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { GoogleDriveAdapter, S3Adapter, type StorageAdapter } from '#lib/server/storage/index.js';

// POST /api/storage-configs/test - Test a storage config connection
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return Response.json({ error: '沒有權限' }, { status: 403 });
	}

	const { configId, config: rawConfig, provider } = await request.json();

	let testConfig: Record<string, string>;
	let effectiveProvider = provider;

	if (configId) {
		// Test an existing config
		const existing = await db.query.storageConfigs.findFirst({
			where: eq(storageConfigs.id, configId)
		});
		if (!existing) {
			return Response.json({ error: '儲存設定不存在' }, { status: 404 });
		}
		testConfig = existing.config as Record<string, string>;
		effectiveProvider = existing.provider;
	} else if (rawConfig && provider) {
		testConfig = rawConfig;
	} else {
		return Response.json({ error: '缺少設定資訊' }, { status: 400 });
	}

	try {
		let adapter: StorageAdapter;
		if (effectiveProvider === 's3' || effectiveProvider === 'r2') {
			adapter = new S3Adapter({
				bucket: testConfig.bucket,
				region: testConfig.region,
				endpoint: testConfig.endpoint,
				accessKeyId: testConfig.accessKeyId,
				secretAccessKey: testConfig.secretAccessKey,
				publicUrl: testConfig.publicUrl
			});
		} else if (effectiveProvider === 'gdrive') {
			adapter = new GoogleDriveAdapter({
				clientId: testConfig.clientId,
				clientSecret: testConfig.clientSecret,
				refreshToken: testConfig.refreshToken,
				folderId: testConfig.folderId
			});
		} else {
			return Response.json({ error: '不支援的儲存提供者' }, { status: 400 });
		}

		const testKey = `_test_connection_${Date.now()}`;
		await adapter.upload(testKey, Buffer.from('test'), { contentType: 'text/plain' });
		await adapter.delete(testKey);
		return Response.json({ success: true, message: '連線測試成功' });
	} catch (error) {
		const message = error instanceof Error ? error.message : '連線測試失敗';
		return Response.json({ success: false, error: message }, { status: 400 });
	}
};
