import { googleErrorMessage, requestGoogleTokens } from '../gdrive-oauth';
import type {
	DirectUpload,
	GoogleDriveConfig,
	StorageAdapter,
	StorageObject,
	UploadOptions,
	UploadResult
} from '../types';

const driveOrigin = 'https://www.googleapis.com';
const filesUrl = driveOrigin + '/drive/v3/files';
const uploadUrl = driveOrigin + '/upload/drive/v3/files';
const folderMimeType = 'application/vnd.google-apps.folder';

const accessTokens = new Map<string, { value: string; expiresAt: number }>();
const pendingTokens = new Map<string, Promise<string>>();
const folderIds = new Map<string, string>();
const fileIds = new Map<string, string>();
const pendingFolders = new Map<string, Promise<string>>();

interface DriveFile {
	id: string;
	name: string;
	mimeType: string;
	size?: string;
	modifiedTime?: string;
}

class GoogleDriveError extends Error {
	constructor(
		public readonly status: number,
		message: string
	) {
		super(message);
	}
}

function escapeQuery(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export class GoogleDriveAdapter implements StorageAdapter {
	private readonly tokenKey: string;

	constructor(private readonly config: GoogleDriveConfig) {
		this.tokenKey = JSON.stringify([config.clientId, config.refreshToken]);
	}

	private async getAccessToken(): Promise<string> {
		const { clientId, clientSecret, refreshToken } = this.config;
		if (!clientId || !clientSecret || !refreshToken) {
			throw new Error('Google Drive 授權設定不完整，請確認設定後使用「授權 Google」');
		}

		const cached = accessTokens.get(this.tokenKey);
		if (cached && cached.expiresAt > Date.now() + 60_000) return cached.value;

		const pending = pendingTokens.get(this.tokenKey);
		if (pending) return pending;

		const refresh = this.refreshAccessToken(clientId, clientSecret, refreshToken);
		pendingTokens.set(this.tokenKey, refresh);
		try {
			return await refresh;
		} finally {
			pendingTokens.delete(this.tokenKey);
		}
	}

	private async refreshAccessToken(
		clientId: string,
		clientSecret: string,
		refreshToken: string
	): Promise<string> {
		const tokens = await requestGoogleTokens(
			new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				refresh_token: refreshToken,
				grant_type: 'refresh_token'
			})
		);
		if (!tokens.access_token || !tokens.expires_in) {
			throw new Error('Google 未回傳有效的存取權杖');
		}

		accessTokens.set(this.tokenKey, {
			value: tokens.access_token,
			expiresAt: Date.now() + tokens.expires_in * 1000
		});
		return tokens.access_token;
	}

	private async request(url: URL, init?: RequestInit): Promise<Response> {
		url.searchParams.set('supportsAllDrives', 'true');
		const headers = new Headers(init?.headers);
		const send = (token: string) => {
			headers.set('Authorization', 'Bearer ' + token);
			return fetch(url, { ...init, headers, redirect: 'manual' });
		};

		const token = await this.getAccessToken();
		let response = await send(token);
		if (response.status === 401) {
			await response.body?.cancel();
			if (accessTokens.get(this.tokenKey)?.value === token) accessTokens.delete(this.tokenKey);
			response = await send(await this.getAccessToken());
		}
		if (!response.ok) {
			throw new GoogleDriveError(
				response.status,
				'Google Drive 請求失敗（' + (await googleErrorMessage(response)) + '）'
			);
		}
		return response;
	}

	private async *listFiles(q: string): AsyncGenerator<DriveFile> {
		const url = new URL(filesUrl);
		url.search = new URLSearchParams({
			q,
			includeItemsFromAllDrives: 'true',
			fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime)',
			pageSize: '1000'
		}).toString();

		let pageToken: string | undefined;
		do {
			if (pageToken) url.searchParams.set('pageToken', pageToken);
			const response = await this.request(url);
			const page: { files?: DriveFile[]; nextPageToken?: string } = await response.json();
			yield* page.files ?? [];
			pageToken = page.nextPageToken;
		} while (pageToken);
	}

	private async findChild(
		parentId: string,
		name: string,
		folder: boolean
	): Promise<string | undefined> {
		const q = [
			"name = '" + escapeQuery(name) + "'",
			"'" + escapeQuery(parentId) + "' in parents",
			'trashed = false',
			'mimeType ' + (folder ? '=' : '!=') + " '" + folderMimeType + "'"
		].join(' and ');
		for await (const file of this.listFiles(q)) {
			return file.id;
		}
	}

	private pathKey(path: string): string {
		return this.config.folderId + ':' + path;
	}

	private async findOrCreateFolder(parentId: string, name: string): Promise<string> {
		const existing = await this.findChild(parentId, name, true);
		if (existing) return existing;

		const url = new URL(filesUrl);
		url.searchParams.set('fields', 'id');
		const response = await this.request(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name, parents: [parentId], mimeType: folderMimeType })
		});
		const folder: { id: string } = await response.json();
		return folder.id;
	}

	private async resolveFolder(parts: string[], create = false): Promise<string | undefined> {
		let parentId = this.config.folderId;
		let path = '';
		for (const name of parts) {
			path = path ? path + '/' + name : name;
			const cacheKey = this.pathKey(path);
			let id = folderIds.get(cacheKey);
			if (!id) {
				const pending = pendingFolders.get(cacheKey);
				if (pending) {
					id = await pending;
				} else if (create) {
					const creation = this.findOrCreateFolder(parentId, name);
					pendingFolders.set(cacheKey, creation);
					try {
						id = await creation;
					} finally {
						pendingFolders.delete(cacheKey);
					}
				} else {
					id = await this.findChild(parentId, name, true);
				}
				if (!id) return;
				folderIds.set(cacheKey, id);
			}
			parentId = id;
		}
		return parentId;
	}

	private async resolveFile(key: string, parentId?: string): Promise<string | undefined> {
		const cacheKey = this.pathKey(key);
		const cached = fileIds.get(cacheKey);
		if (cached) return cached;

		const parts = key.split('/');
		const name = parts.pop()!;
		const folderId = parentId ?? (await this.resolveFolder(parts));
		if (!folderId) return;

		const id = await this.findChild(folderId, name, false);
		if (id) fileIds.set(cacheKey, id);
		return id;
	}

	async upload(key: string, data: Buffer, options?: UploadOptions): Promise<UploadResult> {
		const parts = key.split('/');
		const name = parts.pop()!;
		const parentId = await this.resolveFolder(parts, true);
		if (!parentId) throw new Error('找不到 Google Drive 根資料夾');

		const cacheKey = this.pathKey(key);
		const id = await this.resolveFile(key, parentId);
		let session: URL;
		try {
			session = await this.startUpload(name, parentId, data.length, options, id);
		} catch (error) {
			if (!id || !(error instanceof GoogleDriveError) || error.status !== 404) throw error;
			fileIds.delete(cacheKey);
			const currentId = await this.resolveFile(key, parentId);
			session = await this.startUpload(name, parentId, data.length, options, currentId);
		}

		const body =
			data.buffer instanceof ArrayBuffer
				? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
				: new Uint8Array(data);
		const response = await this.request(session, {
			method: 'PUT',
			headers: {
				'Content-Length': String(data.length),
				'Content-Type': options?.contentType || 'application/octet-stream'
			},
			body
		});
		const file: { id: string } = await response.json();
		fileIds.set(cacheKey, file.id);
		return { key, url: await this.getUrl(key), size: data.length };
	}

	async createUploadUrl(
		key: string,
		{ contentType, size, origin }: { contentType: string; size: number; origin: string }
	): Promise<DirectUpload> {
		const parts = key.split('/');
		const name = parts.pop()!;
		const parentId = await this.resolveFolder(parts, true);
		if (!parentId) throw new Error('找不到 Google Drive 目標資料夾');

		const session = await this.startUpload(
			name,
			parentId,
			size,
			{ contentType },
			undefined,
			origin
		);
		return {
			url: session.href,
			method: 'PUT',
			headers: { 'Content-Type': contentType },
			expiresAt: new Date(Date.now() + 86_400_000).toISOString()
		};
	}

	private async startUpload(
		name: string,
		parentId: string,
		size: number,
		options?: UploadOptions,
		id?: string,
		origin?: string
	): Promise<URL> {
		const url = new URL(id ? uploadUrl + '/' + encodeURIComponent(id) : uploadUrl);
		url.searchParams.set('uploadType', 'resumable');
		url.searchParams.set('fields', 'id');
		const response = await this.request(url, {
			method: id ? 'PATCH' : 'POST',
			headers: {
				'Content-Type': 'application/json; charset=UTF-8',
				'X-Upload-Content-Type': options?.contentType || 'application/octet-stream',
				'X-Upload-Content-Length': String(size),
				...(origin ? { Origin: origin } : {})
			},
			body: JSON.stringify({
				...(id ? {} : { name, parents: [parentId] }),
				properties: options?.metadata
			})
		});
		const location = response.headers.get('Location');
		const session = location && new URL(location, url);
		if (!session || session.origin !== driveOrigin) {
			throw new Error('Google Drive 未回傳有效的上傳工作階段網址');
		}
		return session;
	}

	async download(key: string): Promise<Buffer> {
		const id = await this.resolveFile(key);
		if (!id) throw new Error('找不到 Google Drive 檔案「' + key + '」');

		const url = new URL(filesUrl + '/' + encodeURIComponent(id));
		url.searchParams.set('alt', 'media');
		try {
			const response = await this.request(url);
			return Buffer.from(await response.arrayBuffer());
		} catch (error) {
			if (error instanceof GoogleDriveError && error.status === 404) {
				fileIds.delete(this.pathKey(key));
			}
			throw error;
		}
	}

	async delete(key: string): Promise<void> {
		try {
			const id = await this.resolveFile(key);
			if (id) {
				await this.request(new URL(filesUrl + '/' + encodeURIComponent(id)), { method: 'DELETE' });
			}
		} catch (error) {
			if (!(error instanceof GoogleDriveError) || error.status !== 404) throw error;
		}
		fileIds.delete(this.pathKey(key));
	}

	async getUrl(key: string): Promise<string> {
		return '/uploads/' + key;
	}

	async exists(key: string): Promise<boolean> {
		return Boolean(await this.resolveFile(key));
	}

	async listObjects(prefix = ''): Promise<StorageObject[]> {
		const separator = prefix.lastIndexOf('/');
		const directory = prefix.slice(0, separator + 1);
		const parentId = await this.resolveFolder(directory ? directory.slice(0, -1).split('/') : []);
		const objects: StorageObject[] = [];

		const walk = async (id: string, path: string) => {
			for await (const file of this.listFiles(
				"'" + escapeQuery(id) + "' in parents and trashed = false"
			)) {
				const key = path + file.name;
				if (!key.startsWith(prefix)) continue;

				if (file.mimeType === folderMimeType) {
					folderIds.set(this.pathKey(key), file.id);
					await walk(file.id, key + '/');
				} else {
					fileIds.set(this.pathKey(key), file.id);
					objects.push({
						key,
						size: Number(file.size ?? 0),
						lastModified: file.modifiedTime ? new Date(file.modifiedTime) : undefined
					});
				}
			}
		};

		if (parentId) await walk(parentId, directory);
		return objects;
	}
}
