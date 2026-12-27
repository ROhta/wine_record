import {z} from "zod"

const EnvSchema = z
	.object({
		UPSTASH_VECTOR_REST_URL: z.string().min(1),
		UPSTASH_VECTOR_REST_TOKEN: z.string().min(1),
		R2_PUBLIC_BASE_URL: z.string().default(""),
		OAUTH_ISSUER_BASE_URL: z.string().optional(),
		OAUTH_AUDIENCE: z.string().optional(),
		CRON_SECRET: z.string().optional(),
		PORT: z.coerce.number().int().positive().default(3000),
	})
	.superRefine((e, ctx) => {
		if (Boolean(e.OAUTH_ISSUER_BASE_URL) !== Boolean(e.OAUTH_AUDIENCE)) {
			ctx.addIssue({code: "custom", path: [e.OAUTH_AUDIENCE ? "OAUTH_ISSUER_BASE_URL" : "OAUTH_AUDIENCE"], message: "required"})
		}
	})

export interface Config {
	upstash: {url: string; token: string}
	/** ラベル画像の公開ベース URL。空文字なら、どの imageUrl も受理しない。 */
	imageBaseUrl: string
	/** `null` なら認証 OFF（ローカル/テスト用）。本番は必ず設定する。 */
	auth: {issuerBaseUrl: string; audience: string} | null
	/** /cron/keepalive の共有秘密。`null` ならエンドポイントは無効。 */
	cronSecret: string | null
	port: number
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
		imageBaseUrl: e.R2_PUBLIC_BASE_URL,
		auth: e.OAUTH_ISSUER_BASE_URL && e.OAUTH_AUDIENCE ? {issuerBaseUrl: e.OAUTH_ISSUER_BASE_URL, audience: e.OAUTH_AUDIENCE} : null,
		cronSecret: e.CRON_SECRET || null,
		port: e.PORT,
	}
}
