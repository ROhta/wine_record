import {createHash} from "node:crypto"
import {FieldReader, type Result} from "./fieldReader.js"

/** 署名 URL 経路の上限（contracts/image-storage.md）。 */
export const SIGNED_UPLOAD_MAX_BYTES = 5 * 1024 * 1024
/** base64 経路の上限（デコード後）。 */
export const BASE64_IMAGE_MAX_BYTES = 1024 * 1024
/** get_label_image の返却上限。 */
export const LABEL_IMAGE_RETURN_MAX_BYTES = 2 * 1024 * 1024
/** 署名 URL の期限（秒）。 */
export const SIGNED_UPLOAD_TTL_SECONDS = 5 * 60

export const IMAGE_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const
export type ImageContentType = (typeof IMAGE_CONTENT_TYPES)[number]

const EXTENSIONS: Record<ImageContentType, string> = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}

export function parseImageContentType(raw: unknown): ImageContentType | null {
	return IMAGE_CONTENT_TYPES.find(t => t === raw) ?? null
}

/** マジックバイトで形式を判定する。申告形式は信用しない（research D3）。 */
export function detectImageContentType(bytes: Uint8Array): ImageContentType | null {
	const startsWith = (signature: number[], offset = 0): boolean => signature.every((b, i) => bytes[offset + i] === b)
	if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg"
	if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
	// RIFF....WEBP
	if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"
	return null
}

export function imagePathname(sha256: string, contentType: ImageContentType): string {
	return `labels/${sha256}.${EXTENSIONS[contentType]}`
}

export interface DecodedImage {
	bytes: Buffer
	contentType: ImageContentType
	sizeBytes: number
	sha256: string
	pathname: string
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** `imageBase64` 入力を検証・デコードする。接頭辞なし・不正 base64・上限超過・非画像はエラー。 */
export function decodeBase64Image(raw: unknown): Result<DecodedImage> {
	const fail = (message: string): Result<DecodedImage> => ({ok: false, errors: [{field: "imageBase64", message}]})
	if (typeof raw !== "string" || raw === "" || raw.length % 4 !== 0 || !BASE64_PATTERN.test(raw)) {
		return fail("imageBase64 は data URL 接頭辞なしの base64 文字列で指定してください")
	}
	const bytes = Buffer.from(raw, "base64")
	// Buffer.from は不正文字を黙って落とすため、再エンコードとの一致で厳密に検証する
	if (bytes.toString("base64") !== raw) return fail("imageBase64 が不正な base64 です")
	if (bytes.length > BASE64_IMAGE_MAX_BYTES) {
		return fail(`画像が上限（デコード後 1 MiB）を超えています。長辺 1024px 程度・200 KiB 以下に圧縮してから送ってください`)
	}
	const contentType = detectImageContentType(bytes)
	if (contentType === null) return fail("画像形式を判定できません。JPEG / PNG / WebP のみ対応しています（HEIC は JPEG へ変換してください）")
	const sha256 = createHash("sha256").update(bytes).digest("hex")
	return {ok: true, bytes, contentType, sizeBytes: bytes.length, sha256, pathname: imagePathname(sha256, contentType)}
}

export interface UploadGrantInput {
	contentType: ImageContentType
	sha256: string
	sizeBytes: number
	pathname: string
}

/** `get_upload_url` 入力を検証する。 */
export function validateUploadGrantInput(input: unknown): Result<UploadGrantInput> {
	const reader = new FieldReader(input)
	const contentType = reader.optional("contentType", `contentType は ${IMAGE_CONTENT_TYPES.join(" / ")} のいずれかです`, parseImageContentType)
	if (contentType === null && reader.errors.length === 0) reader.fail("contentType", `contentType は ${IMAGE_CONTENT_TYPES.join(" / ")} のいずれかです`)
	const sha256 = reader.optional("sha256", "sha256 は画像バイト列の sha256（64 桁小文字 hex）で指定してください", v => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : null))
	if (sha256 === null && !reader.errors.some(e => e.field === "sha256")) reader.fail("sha256", "sha256 は画像バイト列の sha256（64 桁小文字 hex）で指定してください")
	const sizeBytes = reader.optional("sizeBytes", `sizeBytes は 1 以上 ${SIGNED_UPLOAD_MAX_BYTES}（5 MiB）以下の整数で指定してください`, v => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= SIGNED_UPLOAD_MAX_BYTES ? v : null))
	if (sizeBytes === null && !reader.errors.some(e => e.field === "sizeBytes")) reader.fail("sizeBytes", `sizeBytes は 1 以上 ${SIGNED_UPLOAD_MAX_BYTES}（5 MiB）以下の整数で指定してください`)
	if (reader.errors.length > 0 || contentType === null || sha256 === null || sizeBytes === null) return {ok: false, errors: reader.errors}
	return {ok: true, contentType, sha256, sizeBytes, pathname: imagePathname(sha256, contentType)}
}

/** 前方一致では `https://img.example.com.evil.com/` を通すため、ホストの完全一致とパスの境界で判定する。 */
export function isAllowedImageUrl(rawUrl: string, allowedBaseUrl: string): boolean {
	const url = URL.parse(rawUrl)
	const base = URL.parse(allowedBaseUrl)
	const withSlash = (path: string): string => (path.endsWith("/") ? path : `${path}/`)
	return url !== null && base !== null && url.protocol === "https:" && url.host === base.host && withSlash(url.pathname).startsWith(withSlash(base.pathname))
}

/** pathname から記録に入れる imageUrl を組み立てる。ベースの query/fragment は落として pathname へ連結する。 */
export function imageUrlFromBase(imageBaseUrl: string, pathname: string): string {
	const file = pathname.replace(/^labels\//, "")
	const base = URL.parse(imageBaseUrl)
	if (base === null) return `${imageBaseUrl.replace(/\/$/, "")}/${file}`
	base.search = ""
	base.hash = ""
	base.pathname = `${base.pathname.replace(/\/$/, "")}/${file}`
	return base.href
}

const IMAGE_FILE_PATTERN = /^([0-9a-f]{64})\.(jpg|png|webp)$/

/** 許可ベース検証を通った imageUrl を pathname へ逆変換する。形が合わなければ null。 */
export function imageUrlToPathname(rawUrl: string, allowedBaseUrl: string): string | null {
	if (!isAllowedImageUrl(rawUrl, allowedBaseUrl)) return null
	const url = URL.parse(rawUrl)
	const base = URL.parse(allowedBaseUrl)
	if (url === null || base === null || url.search !== "" || url.hash !== "") return null
	const rest = url.pathname.slice(base.pathname.replace(/\/$/, "").length).replace(/^\//, "")
	return IMAGE_FILE_PATTERN.test(rest) ? `labels/${rest}` : null
}

/** 配信ルートのパスパラメータ（`<sha256>.<ext>`）を pathname へ変換する。形が合わなければ null。 */
export function imageFileToPathname(file: string): string | null {
	return IMAGE_FILE_PATTERN.test(file) ? `labels/${file}` : null
}

export function contentTypeForPathname(pathname: string): ImageContentType | null {
	if (pathname.endsWith(".jpg")) return "image/jpeg"
	if (pathname.endsWith(".png")) return "image/png"
	if (pathname.endsWith(".webp")) return "image/webp"
	return null
}
