<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { refreshAll } from '$app/navigation';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import type { GoogleDriveConfig, StorageProvider } from '#lib/server/storage/types.js';

	// ===== Site Settings =====
	let siteName = $state('');
	let siteDescription = $state('');
	let ownerName = $state('');
	let headerLinks = $state<{ label: string; url: string }[]>([]);
	let savingSite = $state(false);
	let siteMessage = $state('');

	// ===== Storage Configs =====
	type EditableProvider = Extract<StorageProvider, 's3' | 'r2' | 'gdrive'>;

	function readDriveConfig(config?: Record<string, string>): GoogleDriveConfig {
		return {
			clientId: config?.clientId || '',
			clientSecret: config?.clientSecret || '',
			refreshToken: config?.refreshToken || '',
			folderId: config?.folderId || ''
		};
	}

	function driveConfigComplete(config: GoogleDriveConfig): boolean {
		return Boolean(config.clientId.trim() && config.clientSecret.trim() && config.folderId.trim());
	}

	function driveFormPayload(config: GoogleDriveConfig) {
		return {
			clientId: config.clientId.trim(),
			clientSecret: config.clientSecret.trim(),
			refreshToken: config.refreshToken.trim() || undefined,
			folderId: config.folderId.trim()
		};
	}

	interface StorageConfig {
		id: string;
		provider: string;
		name: string;
		isDefault: boolean;
		config: Record<string, string>;
		createdAt: string;
	}

	let configs = $state<StorageConfig[]>([]);
	let loadingStorage = $state(true);
	let deleteError = $state('');
	let showCreate = $state(false);
	let testing = $state<string | null>(null);
	let testResult = $state<{ configId: string; success: boolean; message: string } | null>(null);

	let formProvider = $state<EditableProvider>('s3');
	let formName = $state('');
	let formIsDefault = $state(false);
	let formBucket = $state('');
	let formRegion = $state('');
	let formEndpoint = $state('');
	let formAccessKeyId = $state('');
	let formSecretAccessKey = $state('');
	let formPublicUrl = $state('');
	let formDrive = $state(readDriveConfig());
	let formReady = $derived(
		Boolean(formName.trim()) &&
			(formProvider === 'gdrive' ? driveConfigComplete(formDrive) : Boolean(formBucket.trim()))
	);
	let saving = $state(false);
	let driveNotice = $state<{ success: boolean; message: string } | null>(null);

	interface SyncResult {
		total: number;
		alreadySynced: number;
		added: number;
		remaining: number;
		errors: number;
		errorDetails: string[];
	}

	let syncing = $state<string | null>(null);
	let syncResult = $state<{ configId: string; result: SyncResult } | null>(null);
	let showSync = $state(false);
	let syncConfigId = $state('');
	let syncPrefix = $state('');

	// Edit state
	let showEdit = $state(false);
	let editId = $state('');
	let editProvider = $state<EditableProvider>('s3');
	let editingDrive = $state(false);
	let editName = $state('');
	let editIsDefault = $state(false);
	let editBucket = $state('');
	let editRegion = $state('');
	let editEndpoint = $state('');
	let editAccessKeyId = $state('');
	let editSecretAccessKey = $state('');
	let editPublicUrl = $state('');
	let editDrive = $state(readDriveConfig());
	let editReady = $derived(
		Boolean(editName.trim()) &&
			(editProvider === 'gdrive'
				? driveConfigComplete(editDrive)
				: Boolean(editBucket.trim()) &&
					(!editingDrive || Boolean(editAccessKeyId.trim() && editSecretAccessKey.trim())))
	);

	onMount(async () => {
		const outcome = page.url.searchParams.get('gdrive');
		if (outcome === 'connected') {
			driveNotice = { success: true, message: 'Google Drive 授權成功' };
		} else if (outcome === 'error') {
			driveNotice = {
				success: false,
				message: page.url.searchParams.get('message') || 'Google Drive 授權失敗'
			};
		}
		await Promise.all([loadSiteSettings(), loadConfigs()]);
	});

	async function loadSiteSettings() {
		try {
			const res = await fetch('/api/site-settings');
			const data = await res.json();
			siteName = (data.settings?.site_name as string) || '';
			siteDescription = (data.settings?.site_description as string) || '';
			ownerName = (data.settings?.owner_name as string) || '';
			headerLinks = Array.isArray(data.settings?.header_links) ? data.settings.header_links : [];
		} catch {
			// ignore
		}
	}

	async function saveSiteSettings() {
		savingSite = true;
		siteMessage = '';
		try {
			const res = await fetch('/api/site-settings', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					settings: {
						site_name: siteName.trim(),
						site_description: siteDescription.trim(),
						owner_name: ownerName.trim(),
						header_links: headerLinks
							.map((link) => ({ label: link.label.trim(), url: link.url.trim() }))
							.filter((link) => link.label && link.url)
					}
				})
			});
			if (res.ok) {
				await refreshAll();
				siteMessage = '已儲存';
				setTimeout(() => (siteMessage = ''), 2000);
			}
		} finally {
			savingSite = false;
		}
	}

	async function loadConfigs() {
		loadingStorage = true;
		try {
			const res = await fetch('/api/storage-configs');
			const data = await res.json();
			configs = data.configs;
		} finally {
			loadingStorage = false;
		}
	}

	function resetForm() {
		formProvider = 's3';
		formName = '';
		formIsDefault = false;
		formBucket = '';
		formRegion = '';
		formEndpoint = '';
		formAccessKeyId = '';
		formSecretAccessKey = '';
		formPublicUrl = '';
		formDrive = readDriveConfig();
	}

	async function createConfig() {
		if (!formReady) return;
		saving = true;

		try {
			const res = await fetch('/api/storage-configs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					provider: formProvider,
					name: formName.trim(),
					isDefault: formIsDefault,
					config:
						formProvider === 'gdrive'
							? driveFormPayload(formDrive)
							: {
									bucket: formBucket.trim(),
									region: formRegion.trim() || undefined,
									endpoint: formEndpoint.trim() || undefined,
									accessKeyId: formAccessKeyId.trim(),
									secretAccessKey: formSecretAccessKey.trim(),
									publicUrl: formPublicUrl.trim() || undefined
								}
				})
			});

			if (res.ok) {
				showCreate = false;
				resetForm();
				await loadConfigs();
			}
		} finally {
			saving = false;
		}
	}

	async function setDefault(id: string) {
		await fetch(`/api/storage-configs/${id}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ isDefault: true })
		});
		await loadConfigs();
	}

	async function deleteConfig(config: StorageConfig) {
		if (!confirm(`確定要刪除「${config.name}」？`)) return;
		deleteError = '';
		try {
			const res = await fetch(`/api/storage-configs/${config.id}`, { method: 'DELETE' });
			if (!res.ok) {
				const data = await res.json();
				deleteError = data.error || '刪除儲存設定失敗';
				return;
			}
			await loadConfigs();
		} catch {
			deleteError = '刪除儲存設定失敗';
		}
	}

	async function testConnection(configId: string) {
		testing = configId;
		testResult = null;

		try {
			const res = await fetch('/api/storage-configs/test', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ configId })
			});
			const data = await res.json();
			testResult = {
				configId,
				success: res.ok,
				message: data.message || data.error || '未知結果'
			};
		} catch {
			testResult = { configId, success: false, message: '測試失敗' };
		} finally {
			testing = null;
		}
	}

	function openEdit(config: StorageConfig) {
		editId = config.id;
		editProvider = config.provider as EditableProvider;
		editingDrive = editProvider === 'gdrive';
		editName = config.name;
		editIsDefault = config.isDefault;
		editBucket = config.config.bucket || '';
		editRegion = config.config.region || '';
		editEndpoint = config.config.endpoint || '';
		editAccessKeyId = config.config.accessKeyId || '';
		editSecretAccessKey = '';
		editPublicUrl = config.config.publicUrl || '';
		editDrive = readDriveConfig(config.config);
		showEdit = true;
	}

	async function updateConfig() {
		if (!editReady) return;
		saving = true;
		try {
			const res = await fetch(`/api/storage-configs/${editId}`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					provider: editProvider,
					name: editName.trim(),
					isDefault: editIsDefault,
					config:
						editProvider === 'gdrive'
							? driveFormPayload(editDrive)
							: {
									bucket: editBucket.trim(),
									region: editRegion.trim() || undefined,
									endpoint: editEndpoint.trim() || undefined,
									accessKeyId: editAccessKeyId.trim() || undefined,
									secretAccessKey: editSecretAccessKey.trim() || undefined,
									publicUrl: editPublicUrl.trim() || undefined
								}
				})
			});
			if (res.ok) {
				showEdit = false;
				await loadConfigs();
			}
		} finally {
			saving = false;
		}
	}

	function openSync(configId: string) {
		syncConfigId = configId;
		syncPrefix = '';
		showSync = true;
	}

	async function syncStorage(configId: string, prefix: string) {
		showSync = false;
		syncing = configId;
		syncResult = null;
		const result: SyncResult = {
			total: 0,
			alreadySynced: 0,
			added: 0,
			remaining: 0,
			errors: 0,
			errorDetails: []
		};

		const failedKeys: string[] = [];

		try {
			while (true) {
				const res = await fetch('/api/photos/sync', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ storageConfigId: configId, prefix, exclude: failedKeys })
				});
				const data = await res.json().catch(() => null);
				if (!res.ok || !data?.results) {
					result.errors++;
					result.errorDetails.push(data?.error || '同步失敗');
					break;
				}
				const batch: SyncResult & { failedKeys?: string[] } = data.results;
				failedKeys.push(...(batch.failedKeys ?? []));
				if (syncResult === null) {
					result.total = batch.total;
					result.alreadySynced = batch.alreadySynced;
				}
				result.added += batch.added;
				result.remaining = batch.remaining;
				result.errors += batch.errors;
				result.errorDetails.push(...batch.errorDetails);
				syncResult = { configId, result: { ...result, errorDetails: [...result.errorDetails] } };
				// 失敗的檔案下一批會被排除，所以只要這批有處理到檔案就繼續
				if (batch.remaining === 0 || batch.added + batch.errors === 0) break;
			}
		} catch {
			result.errors++;
			result.errorDetails.push('連線失敗');
		} finally {
			syncResult = { configId, result };
			syncing = null;
		}
	}

	function providerLabel(provider: string): string {
		switch (provider) {
			case 's3':
				return 'AWS S3';
			case 'r2':
				return 'Cloudflare R2';
			case 'gdrive':
				return 'Google Drive';
			case 'github':
				return 'GitHub';
			default:
				return provider;
		}
	}
</script>

{#snippet driveFields(prefix: string, config: GoogleDriveConfig)}
	<div class="space-y-2">
		<Label for={prefix + '-client-id'}>用戶端 ID（Client ID）</Label>
		<Input id={prefix + '-client-id'} bind:value={config.clientId} required />
	</div>
	<div class="space-y-2">
		<Label for={prefix + '-client-secret'}>用戶端密鑰（Client Secret）</Label>
		<Input
			id={prefix + '-client-secret'}
			type="password"
			bind:value={config.clientSecret}
			required
		/>
	</div>
	<div class="space-y-2">
		<Label for={prefix + '-refresh-token'}>更新權杖（Refresh Token，選填）</Label>
		<Input id={prefix + '-refresh-token'} type="password" bind:value={config.refreshToken} />
		<p class="text-xs text-muted-foreground">儲存設定後，可在下方列表點選「授權 Google」取得。</p>
	</div>
	<div class="space-y-2">
		<Label for={prefix + '-folder-id'}>資料夾 ID（Folder ID）</Label>
		<Input id={prefix + '-folder-id'} bind:value={config.folderId} required />
		<p class="text-xs text-muted-foreground">
			填入 Google Drive 資料夾網址 drive.google.com/drive/folders/ 後方的 ID。
		</p>
	</div>
	<div class="space-y-2">
		<Label for={prefix + '-redirect-uri'}>重新導向 URI（Redirect URI）</Label>
		<Input
			id={prefix + '-redirect-uri'}
			value={page.url.origin + '/api/storage-configs/gdrive/callback'}
			readonly
		/>
		<p class="text-xs text-muted-foreground">
			將此網址複製到 Google Cloud Console 的授權重新導向 URI。
		</p>
	</div>
{/snippet}

<svelte:head>
	<title>站點設定 - {page.data.siteName}</title>
</svelte:head>

<div class="mx-auto max-w-4xl py-4">
	<h1 class="mb-6 text-2xl font-bold">站點設定</h1>

	<Card.Root class="mb-8">
		<Card.Header>
			<Card.Title>基本設定</Card.Title>
			<Card.Description>站點名稱與描述</Card.Description>
		</Card.Header>
		<Card.Content>
			<form
				onsubmit={(e) => {
					e.preventDefault();
					saveSiteSettings();
				}}
				class="space-y-4"
			>
				<div class="space-y-2">
					<Label for="site-name">站點名稱</Label>
					<Input id="site-name" bind:value={siteName} placeholder="NILPhoto" />
				</div>
				<div class="space-y-2">
					<Label for="site-desc">站點描述</Label>
					<Input id="site-desc" bind:value={siteDescription} placeholder="Photo Gallery" />
				</div>
				<div class="space-y-2">
					<Label for="owner-name">使用者名稱</Label>
					<Input
						id="owner-name"
						bind:value={ownerName}
						placeholder="顯示在頁首右側，留空則不顯示"
					/>
				</div>
				<div class="space-y-2">
					<Label>頁首連結</Label>
					<p class="text-xs text-muted-foreground">
						顯示在登入按鈕左邊。網址可用 https://、mailto: 或站內路徑（/ 開頭）
					</p>
					{#each headerLinks as link, i (i)}
						<div class="flex items-center gap-2">
							<Input bind:value={link.label} placeholder="名稱" class="w-40" />
							<Input bind:value={link.url} placeholder="https://..." class="flex-1" />
							<Button
								type="button"
								variant="ghost"
								size="sm"
								class="text-destructive hover:text-destructive"
								onclick={() => (headerLinks = headerLinks.filter((_, j) => j !== i))}
							>
								移除
							</Button>
						</div>
					{/each}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => (headerLinks = [...headerLinks, { label: '', url: '' }])}
					>
						新增連結
					</Button>
				</div>
				<div class="flex items-center gap-3">
					<Button type="submit" disabled={savingSite}>
						{savingSite ? '儲存中...' : '儲存'}
					</Button>
					{#if siteMessage}
						<span class="text-sm text-green-500">{siteMessage}</span>
					{/if}
				</div>
			</form>
		</Card.Content>
	</Card.Root>

	<div class="mb-4 flex items-center justify-between">
		<div>
			<h2 class="text-lg font-semibold">儲存服務設定</h2>
			<p class="text-sm text-muted-foreground">管理圖片儲存位置。未設定時預設使用本地儲存。</p>
		</div>
		<Dialog.Root bind:open={showCreate}>
			<Dialog.Trigger>
				{#snippet child({ props })}
					<Button {...props} size="sm">新增儲存設定</Button>
				{/snippet}
			</Dialog.Trigger>
			<Dialog.Content class="max-w-lg">
				<Dialog.Header>
					<Dialog.Title>新增儲存設定</Dialog.Title>
					<Dialog.Description>設定 S3、R2 或 Google Drive 儲存服務</Dialog.Description>
				</Dialog.Header>
				<form
					onsubmit={(e) => {
						e.preventDefault();
						createConfig();
					}}
					class="space-y-4"
				>
					<div class="grid grid-cols-2 gap-4">
						<div class="space-y-2">
							<Label for="provider">儲存提供者</Label>
							<select
								id="provider"
								class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
								bind:value={formProvider}
							>
								<option value="s3">AWS S3</option>
								<option value="r2">Cloudflare R2</option>
								<option value="gdrive">Google Drive</option>
							</select>
						</div>
						<div class="space-y-2">
							<Label for="config-name">名稱</Label>
							<Input id="config-name" bind:value={formName} placeholder="例如: 主要儲存" required />
						</div>
					</div>

					{#if formProvider === 'gdrive'}
						{@render driveFields('create-drive', formDrive)}
					{:else}
						<div class="space-y-2">
							<Label for="bucket">Bucket</Label>
							<Input id="bucket" bind:value={formBucket} placeholder="my-bucket" required />
						</div>

						{#if formProvider === 's3'}
							<div class="space-y-2">
								<Label for="region">Region</Label>
								<Input id="region" bind:value={formRegion} placeholder="ap-northeast-1" />
							</div>
						{/if}

						{#if formProvider === 'r2'}
							<div class="space-y-2">
								<Label for="endpoint">Endpoint</Label>
								<Input
									id="endpoint"
									bind:value={formEndpoint}
									placeholder="https://<account-id>.r2.cloudflarestorage.com"
									required
								/>
							</div>
						{/if}

						<div class="grid grid-cols-2 gap-4">
							<div class="space-y-2">
								<Label for="access-key">Access Key ID</Label>
								<Input id="access-key" bind:value={formAccessKeyId} required />
							</div>
							<div class="space-y-2">
								<Label for="secret-key">Secret Access Key</Label>
								<Input id="secret-key" type="password" bind:value={formSecretAccessKey} required />
							</div>
						</div>

						<div class="space-y-2">
							<Label for="public-url">Public URL (選填)</Label>
							<Input
								id="public-url"
								bind:value={formPublicUrl}
								placeholder="https://cdn.example.com"
							/>
							<p class="text-xs text-muted-foreground">CDN 或自訂網域 URL，用於生成公開連結</p>
						</div>
					{/if}

					<div class="flex items-center gap-2">
						<input
							id="is-default"
							type="checkbox"
							bind:checked={formIsDefault}
							class="h-4 w-4 rounded border-input"
						/>
						<Label for="is-default">設為預設儲存</Label>
					</div>

					<Dialog.Footer>
						<Button type="submit" disabled={saving || !formReady}>
							{saving ? '建立中...' : '建立'}
						</Button>
					</Dialog.Footer>
				</form>
			</Dialog.Content>
		</Dialog.Root>
	</div>

	<Card.Root class="mb-4">
		<Card.Content class="p-4">
			<div class="flex items-center gap-3">
				<div class="flex h-10 w-10 items-center justify-center rounded-lg bg-muted">
					<svg
						xmlns="http://www.w3.org/2000/svg"
						width="20"
						height="20"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path
							d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"
						/>
					</svg>
				</div>
				<div>
					<p class="text-sm font-medium">
						目前使用：{configs.find((c) => c.isDefault)?.name || '本地儲存 (data/uploads)'}
					</p>
					<p class="text-xs text-muted-foreground">
						{configs.find((c) => c.isDefault)
							? providerLabel(configs.find((c) => c.isDefault)!.provider)
							: '檔案儲存在伺服器本地目錄'}
					</p>
				</div>
			</div>
		</Card.Content>
	</Card.Root>

	{#if driveNotice}
		<p
			role="status"
			class="mb-4 text-sm {driveNotice.success ? 'text-green-500' : 'text-destructive'}"
		>
			{driveNotice.message}
		</p>
	{/if}
	{#if deleteError}
		<p role="alert" class="mb-4 text-sm text-destructive">{deleteError}</p>
	{/if}

	{#if loadingStorage}
		<div class="flex justify-center py-12">
			<div class="text-muted-foreground">載入中...</div>
		</div>
	{:else if configs.length === 0}
		<Card.Root>
			<Card.Content class="flex flex-col items-center justify-center py-12">
				<p class="text-muted-foreground">尚未設定雲端儲存服務</p>
				<p class="mt-1 text-sm text-muted-foreground">
					目前圖片會儲存在伺服器本地 data/uploads 目錄
				</p>
			</Card.Content>
		</Card.Root>
	{:else}
		<div class="space-y-3">
			{#each configs as config}
				<Card.Root>
					<div class="flex items-center justify-between p-4">
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-2">
								<span class="text-sm font-medium">{config.name}</span>
								<span class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
									{providerLabel(config.provider)}
								</span>
								{#if config.provider === 'gdrive' && !config.config.refreshToken}
									<span class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
										尚未授權
									</span>
								{/if}
								{#if config.isDefault}
									<span class="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
										預設
									</span>
								{/if}
							</div>
							<p class="mt-0.5 text-xs text-muted-foreground">
								{#if config.provider === 'gdrive'}
									資料夾 ID：{config.config.folderId}
								{:else}
									Bucket: {config.config.bucket}
									{#if config.config.region}
										&middot; Region: {config.config.region}
									{/if}
								{/if}
							</p>
						</div>
						<div class="flex flex-wrap items-center justify-end gap-2">
							{#if testResult?.configId === config.id && testing === null}
								<span class="text-xs {testResult.success ? 'text-green-500' : 'text-destructive'}">
									{testResult.message}
								</span>
							{/if}
							<Button variant="outline" size="sm" onclick={() => openEdit(config)}>編輯</Button>
							{#if config.provider === 'gdrive'}
								<Button
									variant="outline"
									size="sm"
									onclick={() => {
										window.location.href =
											'/api/storage-configs/' + config.id + '/gdrive/authorize';
									}}
								>
									授權 Google
								</Button>
							{/if}
							<Button
								variant="outline"
								size="sm"
								onclick={() => testConnection(config.id)}
								disabled={testing !== null}
							>
								{testing === config.id ? '測試中...' : '測試連線'}
							</Button>
							<Button
								variant="outline"
								size="sm"
								onclick={() => openSync(config.id)}
								disabled={syncing !== null || testing !== null}
							>
								{syncing === config.id ? '同步中…' : '同步到資料庫'}
							</Button>
							{#if !config.isDefault}
								<Button variant="ghost" size="sm" onclick={() => setDefault(config.id)}>
									設為預設
								</Button>
							{/if}
							<Button
								variant="ghost"
								size="sm"
								class="text-destructive hover:text-destructive"
								onclick={() => deleteConfig(config)}
							>
								刪除
							</Button>
						</div>
					</div>
					{#if syncing === config.id}
						<p class="border-t px-4 py-3 text-sm text-muted-foreground" role="status">
							{#if syncResult?.configId === config.id}
								已新增 {syncResult.result.added} 張，剩餘 {syncResult.result.remaining} 張
							{:else}
								正在掃描儲存空間…
							{/if}
						</p>
					{:else if syncResult?.configId === config.id}
						<div class="border-t px-4 py-3 text-sm">
							{#if syncResult.result.errors > 0 && syncResult.result.added === 0 && syncResult.result.total === 0}
								<p class="text-destructive">{syncResult.result.errorDetails[0]}</p>
							{:else}
								<div class="flex flex-wrap gap-4 text-muted-foreground">
									<span
										>找到 <strong class="text-foreground">{syncResult.result.total}</strong> 張圖片</span
									>
									<span
										>已同步 <strong class="text-foreground"
											>{syncResult.result.alreadySynced}</strong
										> 張</span
									>
									<span class="text-green-600"
										>新增 <strong>{syncResult.result.added}</strong> 張</span
									>
									{#if syncResult.result.remaining > 0}
										<span>剩餘 <strong>{syncResult.result.remaining}</strong> 張</span>
									{/if}
									{#if syncResult.result.errors > 0}
										<span class="text-destructive"
											>失敗 <strong>{syncResult.result.errors}</strong> 張</span
										>
									{/if}
								</div>
								{#if syncResult.result.errorDetails.length > 0}
									<details class="mt-2">
										<summary class="cursor-pointer text-xs text-destructive">查看錯誤詳情</summary>
										<ul class="mt-1 space-y-0.5 text-xs text-destructive">
											{#each syncResult.result.errorDetails as detail}
												<li>{detail}</li>
											{/each}
										</ul>
									</details>
								{/if}
							{/if}
						</div>
					{/if}
				</Card.Root>
			{/each}
		</div>
	{/if}
</div>

<Dialog.Root bind:open={showSync}>
	<Dialog.Content class="max-w-sm">
		<Dialog.Header>
			<Dialog.Title>同步到資料庫</Dialog.Title>
			<Dialog.Description>留空會掃描整個儲存空間；例如 <code>photos/</code></Dialog.Description>
		</Dialog.Header>
		<form
			class="space-y-4"
			onsubmit={(event) => {
				event.preventDefault();
				void syncStorage(syncConfigId, syncPrefix);
			}}
		>
			<div class="space-y-2">
				<Label for="sync-prefix">資料夾路徑（選填）</Label>
				<Input id="sync-prefix" bind:value={syncPrefix} placeholder="photos/" />
			</div>
			<Dialog.Footer>
				<Button type="submit">開始同步</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={showEdit}>
	<Dialog.Content class="max-w-lg">
		<Dialog.Header>
			<Dialog.Title>編輯儲存設定</Dialog.Title>
			<Dialog.Description>修改儲存服務設定</Dialog.Description>
		</Dialog.Header>
		<form
			onsubmit={(e) => {
				e.preventDefault();
				updateConfig();
			}}
			class="space-y-4"
		>
			<div class="grid grid-cols-2 gap-4">
				<div class="space-y-2">
					<Label for="edit-provider">儲存提供者</Label>
					<select
						id="edit-provider"
						class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						bind:value={editProvider}
					>
						<option value="s3">AWS S3</option>
						<option value="r2">Cloudflare R2</option>
						<option value="gdrive">Google Drive</option>
					</select>
				</div>
				<div class="space-y-2">
					<Label for="edit-name">名稱</Label>
					<Input id="edit-name" bind:value={editName} placeholder="例如: 主要儲存" required />
				</div>
			</div>

			{#if editProvider === 'gdrive'}
				{@render driveFields('edit-drive', editDrive)}
			{:else}
				<div class="space-y-2">
					<Label for="edit-bucket">Bucket</Label>
					<Input id="edit-bucket" bind:value={editBucket} placeholder="my-bucket" required />
				</div>

				{#if editProvider === 's3'}
					<div class="space-y-2">
						<Label for="edit-region">Region</Label>
						<Input id="edit-region" bind:value={editRegion} placeholder="ap-northeast-1" />
					</div>
				{/if}

				{#if editProvider === 'r2'}
					<div class="space-y-2">
						<Label for="edit-endpoint">Endpoint</Label>
						<Input
							id="edit-endpoint"
							bind:value={editEndpoint}
							placeholder="https://<account-id>.r2.cloudflarestorage.com"
							required
						/>
					</div>
				{/if}

				<div class="grid grid-cols-2 gap-4">
					<div class="space-y-2">
						<Label for="edit-access-key">Access Key ID</Label>
						<Input id="edit-access-key" bind:value={editAccessKeyId} placeholder="留空則不變更" />
					</div>
					<div class="space-y-2">
						<Label for="edit-secret-key">Secret Access Key</Label>
						<Input
							id="edit-secret-key"
							type="password"
							bind:value={editSecretAccessKey}
							placeholder="留空則不變更"
						/>
					</div>
				</div>

				<div class="space-y-2">
					<Label for="edit-public-url">Public URL (選填)</Label>
					<Input
						id="edit-public-url"
						bind:value={editPublicUrl}
						placeholder="https://cdn.example.com"
					/>
					<p class="text-xs text-muted-foreground">CDN 或自訂網域 URL，用於生成公開連結</p>
				</div>
			{/if}

			<div class="flex items-center gap-2">
				<input
					id="edit-is-default"
					type="checkbox"
					bind:checked={editIsDefault}
					class="h-4 w-4 rounded border-input"
				/>
				<Label for="edit-is-default">設為預設儲存</Label>
			</div>

			<Dialog.Footer>
				<Button variant="outline" onclick={() => (showEdit = false)}>取消</Button>
				<Button type="submit" disabled={saving || !editReady}>
					{saving ? '儲存中...' : '儲存'}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
