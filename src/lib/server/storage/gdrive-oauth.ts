export const gdriveCallbackPath = '/api/storage-configs/gdrive/callback';
export const gdriveStateCookie = 'gdrive_oauth_state';
export const gdriveStateCookiePath = '/api/storage-configs';

export class GoogleOAuthError extends Error {}

export async function googleErrorMessage(response: Response): Promise<string> {
	const body = await response.json().catch(() => null);
	return (
		body?.error?.message ||
		body?.error_description ||
		(typeof body?.error === 'string' ? body.error : '') ||
		`HTTP ${response.status} ${response.statusText}`.trim()
	);
}

export async function requestGoogleTokens(params: URLSearchParams, fetcher = fetch) {
	const response = await fetcher('https://oauth2.googleapis.com/token', {
		method: 'POST',
		body: params
	});
	if (!response.ok) {
		throw new GoogleOAuthError(`Google 授權失敗（${await googleErrorMessage(response)}）`);
	}

	return (await response.json()) as {
		access_token?: string;
		expires_in?: number;
		refresh_token?: string;
	};
}
