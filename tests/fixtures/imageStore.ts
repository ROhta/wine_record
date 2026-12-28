import {SIGNED_UPLOAD_MAX_BYTES, SIGNED_UPLOAD_TTL_SECONDS, type ImageContentType} from "../../src/domain/imageInput.js"
import type {ImageStore, PresignRequest} from "../../src/storage/imageStore.js"

/** 最小の JPEG（マジックバイトのみ）。画像バイト列が必要なテストで共有する。 */
export const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])

interface FakeImage {
	bytes: Buffer
	contentType: string
}

/**
 * メモリ上のフェイク ImageStore。署名条件を `presigns` に記録し、
 * `failPut` / `failPresign` で障害を模擬できる。
 */
export interface FakeImageStore {
	store: ImageStore
	images: Map<string, FakeImage>
	presigns: (PresignRequest & {maxSizeBytes: number; ttlSeconds: number})[]
	puts: string[]
	failPut: boolean
	failPresign: boolean
}

export function makeFakeImageStore(initial: Record<string, FakeImage> = {}): FakeImageStore {
	const fake: FakeImageStore = {
		images: new Map(Object.entries(initial)),
		presigns: [],
		puts: [],
		failPut: false,
		failPresign: false,
		store: {
			head: pathname => {
				const image = fake.images.get(pathname)
				return Promise.resolve(image === undefined ? null : {sizeBytes: image.bytes.length, contentType: image.contentType})
			},
			put: (pathname, bytes, contentType: ImageContentType) => {
				if (fake.failPut) return Promise.reject(new Error("blob put failed"))
				if (fake.images.has(pathname)) return Promise.reject(new Error("blob already exists"))
				fake.puts.push(pathname)
				fake.images.set(pathname, {bytes: Buffer.from(bytes), contentType})
				return Promise.resolve()
			},
			get: pathname => {
				const image = fake.images.get(pathname)
				if (image === undefined) return Promise.resolve(null)
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(image.bytes))
						controller.close()
					},
				})
				return Promise.resolve({stream, contentType: image.contentType, sizeBytes: image.bytes.length})
			},
			presign: request => {
				if (fake.failPresign) return Promise.reject(new Error("blob presign failed"))
				fake.presigns.push({...request, maxSizeBytes: SIGNED_UPLOAD_MAX_BYTES, ttlSeconds: SIGNED_UPLOAD_TTL_SECONDS})
				return Promise.resolve({
					uploadUrl: `https://store.private.blob.vercel-storage.com/${request.pathname}?signature=fake`,
					expiresAt: "2026-12-27T15:05:00.000Z",
				})
			},
		},
	}
	return fake
}
