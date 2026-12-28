import {z} from "zod"

const EnvSchema = z
	.object({
		UPSTASH_VECTOR_REST_URL: z.string().min(1),
		UPSTASH_VECTOR_REST_TOKEN: z.string().min(1),
		IMAGE_BASE_URL: z.string().optional(),
		BLOB_STORE_ID: z.string().optional(),
		BLOB_READ_WRITE_TOKEN: z.string().optional(),
		OAUTH_ISSUER_BASE_URL: z.string().optional(),
		OAUTH_AUDIENCE: z.string().optional(),
		CRON_SECRET: z.string().optional(),
		PORT: z.coerce.number().int().positive().default(3000),
	})
	.superRefine((e, ctx) => {
		if (e.IMAGE_BASE_URL) {
			const url = URL.parse(e.IMAGE_BASE_URL)
			// query/fragment 付きだと生成 URL と逆変換の契約が一致しないため読込時に拒否する。
			// 空の末尾 ? / # は URL.search / hash が空文字になるため、元の文字列でも判定する
			if (url === null || url.protocol !== "https:" || url.search !== "" || url.hash !== "" || /[?#]/.test(e.IMAGE_BASE_URL)) {
				ctx.addIssue({code: "custom", path: ["IMAGE_BASE_URL"], message: "must be an https URL without query or fragment"})
			}
		}
		if (Boolean(e.OAUTH_ISSUER_BASE_URL) !== Boolean(e.OAUTH_AUDIENCE)) {
			ctx.addIssue({code: "custom", path: [e.OAUTH_AUDIENCE ? "OAUTH_ISSUER_BASE_URL" : "OAUTH_AUDIENCE"], message: "required"})
		}
	})

export interface Config {
	upstash: {url: string; token: string}
	/** ラベル画像の許可ベース URL（配信オリジン + /images）。空文字なら、どの imageUrl も受理しない。 */
	imageBaseUrl: string
	/** Blob ストアが接続されているか。false の環境では画像機能が無効。 */
	blobEnabled: boolean
	/** `null` なら認証 OFF（ローカル/テスト用）。本番は必ず設定する。 */
	auth: {issuerBaseUrl: string; audience: string} | null
	/** /cron/keepalive の共有秘密。`null` ならエンドポイントは無効。 */
	cronSecret: string | null
	port: number
}

/** audience オリジン + /images。audience が URL でなければ空（imageUrl 全拒否）。 */
function audienceImageBaseUrl(audience: string | undefined): string {
	const url = audience === undefined ? null : URL.parse(audience)
	return url === null ? "" : `${url.origin}/images`
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
	const result = EnvSchema.safeParse(env)
	if (!result.success) {
		// 値には秘匿情報があるため、エラーにはフィールド名だけを出す
		const fields = new Set(result.error.issues.map(i => i.path.join("."))).values().toArray().toSorted()
		throw new Error(`環境変数が不正または欠落しています: ${fields.join(", ")}`)
	}
	const e = result.data
	return {
		upstash: {url: e.UPSTASH_VECTOR_REST_URL, token: e.UPSTASH_VECTOR_REST_TOKEN},
		imageBaseUrl: e.IMAGE_BASE_URL || audienceImageBaseUrl(e.OAUTH_AUDIENCE),
		blobEnabled: Boolean(e.BLOB_STORE_ID || e.BLOB_READ_WRITE_TOKEN),
		auth: e.OAUTH_ISSUER_BASE_URL && e.OAUTH_AUDIENCE ? {issuerBaseUrl: e.OAUTH_ISSUER_BASE_URL, audience: e.OAUTH_AUDIENCE} : null,
		cronSecret: e.CRON_SECRET || null,
		port: e.PORT,
	}
}
