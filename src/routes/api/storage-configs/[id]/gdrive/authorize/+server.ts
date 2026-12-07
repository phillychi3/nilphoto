import { randomBytes } from 'node:crypto';
import { error, redirect, type RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from '#lib/server/db/index.js';
import { storageConfigs } from '#lib/server/db/schema.js';
import {
	gdriveCallbackPath,
	gdriveStateCookie,
	gdriveStateCookiePath
} from '#lib/server/storage/gdrive-oauth.js';

export const GET: RequestHandler = async ({ locals, params, cookies, url }) => {
	if (locals.user?.role !== 'admin') error(403, '沒有權限');

	const existing = await db.query.storageConfigs.findFirst({
		where: eq(storageConfigs.id, params.id!)
	});
	if (!existing || existing.provider !== 'gdrive') error(404, 'Google Drive 儲存設定不存在');

	const { clientId } = existing.config as Record<string, string>;
	if (!clientId) error(400, '缺少 Google Drive 用戶端 ID');

	const state = randomBytes(32).toString('base64url');
	cookies.set(gdriveStateCookie, JSON.stringify({ state, configId: existing.id }), {
		path: gdriveStateCookiePath,
		httpOnly: true,
		sameSite: 'lax',
		maxAge: 600
	});

	const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
	authorization.search = new URLSearchParams({
		client_id: clientId,
		redirect_uri: url.origin + gdriveCallbackPath,
		response_type: 'code',
		scope: 'https://www.googleapis.com/auth/drive',
		access_type: 'offline',
		prompt: 'consent',
		state
	}).toString();
	redirect(302, authorization, { external: ['https://accounts.google.com'] });
};
