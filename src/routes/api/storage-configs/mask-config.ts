export function maskStorageConfig(config: Record<string, string>) {
	return {
		...config,
		accessKeyId: config.accessKeyId ? '***' + config.accessKeyId.slice(-4) : undefined,
		secretAccessKey: config.secretAccessKey ? '********' : undefined,
		...(config.clientSecret ? { clientSecret: '********' } : {}),
		...(config.refreshToken ? { refreshToken: '********' } : {})
	};
}
