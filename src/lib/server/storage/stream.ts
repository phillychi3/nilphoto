export function bufferToStream(
	buffer: Buffer,
	chunkSize = 1024 * 1024
): ReadableStream<Uint8Array> {
	if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
		throw new RangeError('區塊大小必須是正整數');
	}

	let offset = 0;
	return new ReadableStream({
		pull(controller) {
			if (offset < buffer.length) {
				const end = Math.min(offset + chunkSize, buffer.length);
				controller.enqueue(buffer.subarray(offset, end));
				offset = end;
			}
			if (offset === buffer.length) controller.close();
		}
	});
}
