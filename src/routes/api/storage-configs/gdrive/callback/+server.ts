import { error, redirect, type RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '#lib/server/db/index.js';
import { storageConfigs } from '#lib/server/db/schema.js';
import {
	GoogleOAuthError,
	gdriveCallbackPath,
	gdriveStateCookie,
	gdriveStateCookiePath,
	requestGoogleTokens
} from '#lib/server/storage/gdrive-oauth.js';

export const GET: RequestHandler = async ({ locals, cookies, url, fetch }) => {
	if (locals.user?.role !== 'admin') error(403, '沒有權限');

	const saved = cookies.get(gdriveStateCookie);
	cookies.delete(gdriveStateCookie, { path: gdriveStateCookiePath });

	try {
		const state = url.searchParams.get('state');
		const authorization: { state?: string; configId?: string } = JSON.parse(saved ?? '{}');
		if (!state || state !== authorization?.state || !authorization.configId) {
			throw new GoogleOAuthError('Google 授權已逾時或驗證失敗，請重新授權');
		}

		const code = url.searchParams.get('code');
		if (!code || url.searchParams.has('error')) throw new GoogleOAuthError('Google 授權未完成');

		const existing = await db.query.storageConfigs.findFirst({
			where: eq(storageConfigs.id, authorization.configId)
		});
		if (!existing || existing.provider !== 'gdrive') {
			throw new GoogleOAuthError('Google Drive 儲存設定不存在');
		}

		const { clientId, clientSecret } = existing.config as Record<string, string>;
		if (!clientId || !clientSecret) throw new GoogleOAuthError('Google Drive 授權設定不完整');

		const tokens = await requestGoogleTokens(
			new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				code,
				redirect_uri: url.origin + gdriveCallbackPath,
				grant_type: 'authorization_code'
			}),
			fetch
		);
		if (!tokens.refresh_token) {
			throw new GoogleOAuthError('Google 未回傳更新權杖，請重新授權');
		}

		const [updated] = await db
			.update(storageConfigs)
			.set({
				config: sql`json_set(${storageConfigs.config}, '$.refreshToken', ${tokens.refresh_token})`
			})
			.where(
				and(
					eq(storageConfigs.id, existing.id),
					eq(storageConfigs.provider, 'gdrive'),
					sql`json_extract(${storageConfigs.config}, '$.clientId') = ${clientId}`,
					sql`json_extract(${storageConfigs.config}, '$.clientSecret') = ${clientSecret}`
				)
			)
			.returning({ id: storageConfigs.id });
		if (!updated) throw new GoogleOAuthError('Google Drive 授權設定已變更，請重新授權');
	} catch (cause) {
		const message = cause instanceof GoogleOAuthError ? cause.message : 'Google Drive 授權失敗';
		redirect(302, '/admin/settings?' + new URLSearchParams({ gdrive: 'error', message }));
	}

	redirect(302, '/admin/settings?gdrive=connected');
};
