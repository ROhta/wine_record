import {createHash, randomUUID, timingSafeEqual} from "node:crypto"
import type {AddressInfo} from "node:net"
import {Readable} from "node:stream"
import express, {type Express, type Request, type RequestHandler, type Response} from "express"
import {rateLimit} from "express-rate-limit"
import helmet from "helmet"
import {z} from "zod"
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js"
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import type {CallToolResult} from "@modelcontextprotocol/sdk/types.js"
import {buildProtectedResourceMetadata, buildWwwAuthenticate} from "./auth/protectedResourceMetadata.js"
import {createOAuthVerifier, type TokenVerifier} from "./auth/tokenVerifier.js"
import {loadConfig, type Config} from "./config.js"
import type {Result} from "./domain/fieldReader.js"
import {IMAGE_CONTENT_TYPES, imageFileToPathname} from "./domain/imageInput.js"
import {validateRecordInput, type ValidationResult} from "./domain/recordInput.js"
import {regionToParts, type RegionPath} from "./domain/region.js"
import {EXPRESSION_CATEGORIES, JSA_TAXONOMY} from "./domain/taxonomy.js"
import {WINE_STYLE_LABELS, WINE_STYLE_LIST} from "./domain/wineRecord.js"
import {SEARCH_AXES} from "./search/searchQuery.js"
import {createSearchWines, type SearchResult} from "./search/searchWines.js"
import {createBlobImageStore, type ImageStore} from "./storage/imageStore.js"
import {createVectorStore} from "./storage/vectorStore.js"
import {getJsaTaxonomy, type GetJsaTaxonomyResult} from "./tools/getJsaTaxonomy.js"
import {createGetLabelImage, type GetLabelImageResult} from "./tools/getLabelImage.js"
import {createGetUploadUrl, type GetUploadUrlResult} from "./tools/getUploadUrl.js"
import {createRecordWine, type RecordWineResult} from "./tools/recordWine.js"

export interface McpServerDeps {
	recordWine: (input: unknown) => Promise<RecordWineResult>
	previewRecord: (input: unknown) => ValidationResult
	getJsaTaxonomy: (input: unknown) => GetJsaTaxonomyResult
	searchWines: (input: unknown) => Promise<SearchResult>
	getUploadUrl: (input: unknown) => Promise<GetUploadUrlResult>
	getLabelImage: (input: unknown) => Promise<GetLabelImageResult>
}

interface AuthGate {
	verify: TokenVerifier
	issuerBaseUrl: string
	audience: string
}

export interface KeepaliveGate {
	secret: string
	ping: () => Promise<unknown>
}

/** `auth` が無ければ認証 OFF、`keepalive` が無ければ /cron/keepalive は 404。 */
export interface ServerContext {
	deps: McpServerDeps
	auth?: AuthGate | null
	keepalive?: KeepaliveGate | null
	/** GET /images 配信。無ければ 404。 */
	images?: {imageStore: ImageStore | null} | null
}

const text = z.string().nullish()
const regionSchema = z.object({country: text, region: text, subregion: text, commune: text}).nullish()

/** 業務ルールは validateRecordInput が検証するため、ここは緩くする。書き漏らしたキーは黙って落ちるので、全項目を並べる。 */
const recordWineInputSchema = {
	name: z.string().optional().describe("ワイン名（必須・非空）"),
	color: z.string().optional().describe('"white" または "red"（style 指定時は省略可。その場合は style から導出する）'),
	producer: text.describe("生産者（任意）"),
	region: regionSchema.describe("産地（国/地方/小地区/村。階層・任意）"),
	vintage: z.union([z.number(), z.string()]).nullish().describe('収穫年 / "NV" / null'),
	importer: text.describe("輸入者（任意）"),
	store: text.describe("購入店（任意）"),
	appearanceTerms: z.array(z.string()).optional().describe("外観の表現（JSA 語彙内のみ）"),
	aromaTerms: z.array(z.string()).optional().describe("香りの表現（JSA 語彙内のみ）"),
	tasteTerms: z
		.array(z.union([z.string(), z.object({subcategory: z.string(), term: z.string()})]))
		.optional()
		.describe("味わいの表現（JSA 語彙内のみ。文字列、またはサブカテゴリを特定する {subcategory, term} 形式）"),
	imageUrl: text.describe("ラベル画像 URL（自ストレージの https のみ・任意。get_upload_url で取得したもの）"),
	imageBase64: text.describe("ラベル画像の base64（任意・接頭辞なし）。デコード後 1 MiB 以下、JPEG / PNG / WebP のみ（HEIC は JPEG へ変換）。" + "長辺 1024px 程度・200 KiB 以下への圧縮を推奨。imageUrl と同時指定不可。保存時にアップロードし、失敗時は画像なしで記録して imageWarning を返す"),
	style: text.describe(`スタイル（任意）: ${WINE_STYLE_LIST}`),
	grapeVarieties: z
		.array(z.object({nameEn: text, nameJa: text}))
		.nullish()
		.describe("品種（任意・最大 5 件。英名 nameEn / 日本語名 nameJa の少なくとも一方）"),
	rating: z.number().nullish().describe("評価（任意。0〜5 の 0.5 刻み）"),
	alcoholPercent: z.number().nullish().describe("アルコール度数 %（任意。0 超 100 以下）"),
	drankAt: text.describe("飲んだ日（任意。YYYY-MM-DD）"),
	purchasedAt: text.describe("買った日（任意。YYYY-MM-DD）"),
	drankPlace: text.describe("飲んだ場所（任意）"),
	impression: text.describe("飲んだ感想（任意）"),
	memo: text.describe("メモ（任意）"),
	nameAlt: text.describe("ワイン名の別表記（任意）"),
	producerAlt: text.describe("生産者の別表記（任意）"),
	tasteStages: z
		.object({
			volume: text,
			sweetness: text,
			fruitiness: text,
			astringency: text,
			acidity: text,
		})
		.nullish()
		.describe(
			"味わいの段階表現（任意・変換入力。記録には保持せず JSA 語彙へ変換して格納する）。" +
				"volume: 軽い/やや軽い/普通/やや重い/重い、sweetness: 辛い/やや辛い/普通/やや甘い/甘い、" +
				"fruitiness: スパイシー/ややスパイシー/普通/ややフルーティ/フルーティ、" +
				"astringency: 控えめ/やや控えめ/普通/やや強い/強い、acidity: まろやか/ややまろやか/普通/ややシャープ/シャープ。" +
				"各軸「不明」は未入力として無視する",
		),
	aromaDescriptors: z.array(z.string()).nullish().describe("香りの自由記述（任意・変換入力。英語の語リスト。記録には保持せず辞書で JSA 香り語彙へ変換して格納する。各要素内のカンマ区切りも分解する）"),
}

const AXIS_LABELS = {appearance: "外観", aroma: "香り", taste: "味わい", overall: "全体"}

const orDash = (value: string | number | null): string => (value === null || value === "" ? "—" : String(value))
const withAlt = (name: string | null, alt: string | null): string => `${orDash(name)}${alt === null ? "" : `（別表記: ${alt}）`}`
const formatRegion = (region: RegionPath): string => orDash(regionToParts(region).join(" > "))

/** 結果を、人が読むテキストと structuredContent の両方で返す。 */
function respond<T>(result: Result<T>, format: (value: T) => {lines: string[]; data: Record<string, unknown>}): CallToolResult {
	const {lines, data} = result.ok ? format(result) : {lines: result.errors.map(e => `${e.field}: ${e.message}`), data: {errors: result.errors}}
	return {...(!result.ok && {isError: true}), content: [{type: "text", text: lines.join("\n")}], structuredContent: data}
}

export function createMcpServer(deps: McpServerDeps): McpServer {
	const server = new McpServer({name: "wine-record", version: "0.1.0"})

	server.registerTool(
		"record_wine",
		{
			title: "ワインを記録する",
			description:
				"確認済みのワイン記録を永続化する。**ユーザーが内容を明示的に承認した後にのみ呼ぶこと**" +
				'（保存前の確認は preview_record で行う）。name は必須・非空、color は "white" または "red"（style 指定時は省略可で導出する）、' +
				"各 *Terms は当該 color の JSA 語彙内のみ、imageUrl は自ストレージの https のみ。" +
				"スタイル・品種・評価・飲んだ日/場所等の拡張項目はすべて任意。" +
				"段階表現（tasteStages）と香りの自由記述（aromaDescriptors）は JSA 語彙へ変換して格納し、生値は保持しない。" +
				"検証に失敗した場合は保存せず、フィールド別エラーを返す。",
			inputSchema: recordWineInputSchema,
		},
		async args =>
			respond(await deps.recordWine(args), ({wineId, recordedAt, imageUrl, imageWarning}) => {
				const data = {wineId, recordedAt, ...(imageUrl === undefined ? {} : {imageUrl}), ...(imageWarning === undefined ? {} : {imageWarning})}
				return {lines: [JSON.stringify(data)], data}
			}),
	)

	server.registerTool(
		"preview_record",
		{
			title: "記録内容をプレビュー（保存しない）",
			description: "抽出した下書きを正規化・検証し、保存される内容をテキストで返す（読み取り専用・保存しない）。record_wine の前にこれで内容を提示し、ユーザーの明示承認を得ること。拡張項目・style から導出された color・変換後の JSA タグに加え、変換できなかった段階表現・香りの語は未変換一覧として提示する。",
			inputSchema: recordWineInputSchema,
		},
		args =>
			respond(deps.previewRecord(args), ({value: p, unconverted, image}) => ({
				lines: [
					"以下の内容で保存します。誤りがあれば修正を指示してください。承認する場合のみ record_wine を呼びます。",
					`名前: ${withAlt(p.name, p.nameAlt)}`,
					`色: ${p.color}`,
					`スタイル: ${orDash(p.style && WINE_STYLE_LABELS[p.style])}`,
					`生産者: ${withAlt(p.producer, p.producerAlt)}`,
					`産地: ${formatRegion(p.region)}`,
					`ヴィンテージ: ${orDash(p.vintage)}`,
					`品種: ${orDash(p.grapeVarieties.map(v => [v.nameEn, v.nameJa].filter(x => x !== null).join(" / ")).join(", "))}`,
					`評価: ${orDash(p.rating)}`,
					`アルコール度数: ${orDash(p.alcoholPercent && `${p.alcoholPercent}%`)}`,
					`輸入者: ${orDash(p.importer)}`,
					`購入店: ${orDash(p.store)}`,
					`買った日: ${orDash(p.purchasedAt)}`,
					`飲んだ日: ${orDash(p.drankAt)}`,
					`飲んだ場所: ${orDash(p.drankPlace)}`,
					...EXPRESSION_CATEGORIES.map(c => `${AXIS_LABELS[c]}: ${orDash(p[`${c}Terms`].join(", "))}`),
					`感想: ${orDash(p.impression)}`,
					`メモ: ${orDash(p.memo)}`,
					`画像: ${image === null ? orDash(p.imageUrl) : `base64 添付（${{"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WebP"}[image.contentType]}、${Math.ceil(image.bytes.length / 1024)} KiB）。保存時にアップロードします`}`,
					...(unconverted.length > 0 ? ["未変換（JSA 語彙へ変換できず保存されません）:"] : []),
					...unconverted.map(u => `- ${u.field}: ${u.value}（${u.reason === "superseded-by-explicit" ? "明示指定を優先" : "対応する JSA 語彙なし"}）`),
				],
				data: {preview: p, unconverted, ...(image === null ? {} : {image: {contentType: image.contentType, sizeBytes: image.bytes.length}})},
			})),
	)

	server.registerTool(
		"get_jsa_taxonomy",
		{
			title: "JSA テイスティング用語を取得",
			description:
				"外観・香り・味わいの定義済み表現語彙（JSA テイスティング用語）を返す。" +
				'color は "white" または "red"（必須。白用/赤用で語彙が異なる）。category 指定で該当カテゴリのみ。' +
				"サブカテゴリ（清澄度・色調…）ごとに selectCount（試験での選択数の目安・参考情報）と terms を返す。" +
				"ユーザーはこの語彙からのみ表現を選ぶ（record_wine は語彙外を拒否する）。",
			inputSchema: {
				color: z.string().optional().describe('"white" または "red"（必須）'),
				category: z.string().optional().describe("appearance / aroma / taste（任意。未指定は全カテゴリ）"),
			},
		},
		args =>
			respond(deps.getJsaTaxonomy(args), ({value}) => ({
				lines: [
					`JSA テイスティング用語（${value.color} / version ${value.version}）`,
					...EXPRESSION_CATEGORIES.flatMap(c => {
						const groups = value[c]
						return groups === undefined ? [] : [`\n【${AXIS_LABELS[c]}】`, ...groups.map(g => `- ${g.name}（目安 ${g.selectCount} 個）: ${g.terms.join(" / ")}`)]
					}),
				],
				data: {...value},
			})),
	)

	server.registerTool(
		"search_wines",
		{
			title: "ワインを観点別に検索する",
			description:
				"記録済みワインを、外観・香り・味わいの自然文表現で観点ごとに独立して意味検索し、産地・ヴィンテージ・色・品種・スタイル・評価下限・飲んだ場所で構造的に絞り込む（読み取り専用）。" +
				"自然文（「外観は…味わいは…スペインの赤」）は呼び出し側で観点別の表現と構造条件に分解して渡すこと。構造条件は exact 一致で、意味検索の近さでは代替しない。" +
				"overall は全体テキスト（名前・別表記・品種・飲んだ場所・感想・メモ等）への意味検索フレーズで、明示指定したときだけ独立の軸として効く（感想の内容で探す場合などに使う）。" +
				"appearance/aroma/taste（観点表現）・overall または構造条件の最低ひとつが必須。weights で観点と overall の重み（>0・既定均等）、limit で件数（既定 10）。" +
				"結果には保存済みの拡張項目（スタイル・品種・評価・感想・メモ等）も含まれる。",
			inputSchema: {
				appearance: z.string().optional().describe("外観の表現（自然文・任意）"),
				aroma: z.string().optional().describe("香りの表現（自然文・任意）"),
				taste: z.string().optional().describe("味わいの表現（自然文・任意）"),
				overall: z.string().optional().describe("全体テキストへの意味検索フレーズ（自然文・任意・明示指定時のみ効く）"),
				region: regionSchema.describe("産地の構造的絞り込み（階層・任意・exact 一致）"),
				vintage: z.union([z.number(), z.string()]).nullish().describe('ヴィンテージの絞り込み（収穫年 / "NV" / null・任意）'),
				color: z.string().optional().describe('色の絞り込み（"white" または "red"・任意）'),
				grapeVariety: z.string().optional().describe("品種の絞り込み（英名・日本語名と exact 一致・英名は大文字小文字無視・任意）"),
				style: z.string().optional().describe(`スタイルの絞り込み（${WINE_STYLE_LIST}・任意）`),
				minRating: z.number().optional().describe("評価下限（0〜5・評価なしの記録は除外・任意）"),
				drankPlace: z.string().optional().describe("飲んだ場所の絞り込み（exact 一致・任意）"),
				weights: z.object({appearance: z.number().optional(), aroma: z.number().optional(), taste: z.number().optional(), overall: z.number().optional()}).nullish().describe("観点と overall の重み（各 > 0・未指定は均等）"),
				limit: z.number().optional().describe("返却件数上限（≥1・既定 10）"),
			},
		},
		async args =>
			respond(await deps.searchWines(args), ({items}) => ({
				lines: [
					items.length === 0 ? "該当するワインは見つかりませんでした。" : `${items.length} 件ヒット`,
					...items.map((it, i) => {
						const head = `${i + 1}. ${orDash(it.name)}${it.producer === null ? "" : `（${it.producer}）`} / ${formatRegion(it.region)} / ${orDash(it.vintage)} / ${orDash(it.color)}`
						if (it.score === undefined) return head
						const scores = {...it.aspectScores, overall: it.overallScore}
						const breakdown = SEARCH_AXES.flatMap(axis => (scores[axis] === undefined ? [] : [`${AXIS_LABELS[axis]} ${scores[axis].toFixed(3)}`])).join("・")
						return `${head} — スコア ${it.score.toFixed(3)}${breakdown === "" ? "" : `（${breakdown}）`}`
					}),
				],
				data: {items},
			})),
	)

	server.registerTool(
		"get_upload_url",
		{
			title: "ラベル画像のアップロード用署名 URL を発行する",
			description:
				"ラベル画像を直接アップロードするための短命（5 分・1 回のみ有効）署名 URL を発行する。" +
				"シェルを持つエージェント向け。手順: (1) 画像の sha256 を計算する（例: shasum -a 256 label.jpg）。" +
				`(2) contentType（${IMAGE_CONTENT_TYPES.join(" / ")}）・sha256（64 桁小文字 hex）・sizeBytes（5 MiB 以下）で本ツールを呼ぶ。` +
				'(3) 返された uploadUrl へ PUT する（例: curl -X PUT -H "Content-Type: image/jpeg" --data-binary @label.jpg "<uploadUrl>"）。' +
				"(4) 返された imageUrl を record_wine の imageUrl に入れて記録する。" +
				"alreadyUploaded が true の場合は同一画像が保存済みなので PUT を省略して imageUrl をそのまま使う。" +
				"圧縮推奨: 長辺 1600px 程度。サイズ超過・形式不一致・期限切れの PUT は拒否される。",
			inputSchema: {
				contentType: z
					.string()
					.optional()
					.describe(`${IMAGE_CONTENT_TYPES.join(" / ")}（必須）`),
				sha256: z.string().optional().describe("画像バイト列の sha256（64 桁小文字 hex・必須）"),
				sizeBytes: z.number().optional().describe("画像サイズ（バイト・1 以上 5 MiB 以下・必須）"),
			},
		},
		async args =>
			respond(await deps.getUploadUrl(args), grant => {
				const lines = grant.alreadyUploaded
					? [`同一画像は保存済みです。PUT を省略して imageUrl を記録に使ってください。`, `imageUrl: ${grant.imageUrl}`]
					: [`uploadUrl へ 5 分以内に 1 回だけ PUT してください（Content-Type: ${grant.contentType}、上限 ${grant.maxSizeBytes} バイト）。`, `uploadUrl: ${grant.uploadUrl}`, `expiresAt: ${grant.expiresAt}`, `アップロード後は imageUrl を record_wine に入れてください: ${grant.imageUrl}`]
				return {lines, data: {...grant}}
			}),
	)

	server.registerTool(
		"get_label_image",
		{
			title: "ラベル画像を取得する",
			description: "記録に保存されたラベル画像（imageUrl）を取得して表示する（読み取り専用）。" + "search_wines の結果に imageUrl がある記録について、その URL を渡すこと。返却上限は 2 MiB で、超過時は認証付き HTTP ルートでの取得を案内する。",
			inputSchema: {
				imageUrl: z.string().optional().describe("記録の imageUrl（必須）"),
			},
		},
		async args => {
			const result = await deps.getLabelImage(args)
			if (!result.ok) return respond(result, () => ({lines: [], data: {}}))
			return {
				content: [
					{type: "text" as const, text: `ラベル画像（${result.contentType}、${result.sizeBytes} バイト）`},
					{type: "image" as const, data: result.base64, mimeType: result.contentType},
				],
				structuredContent: {contentType: result.contentType, sizeBytes: result.sizeBytes},
			}
		},
	)

	return server
}

/** 長さや一致位置が応答時間に出ないよう、ダイジェスト同士を定数時間で比べる。 */
function bearerMatches(header: string | undefined, secret: string): boolean {
	const digest = (v: string): Buffer => createHash("sha256").update(v).digest()
	return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`))
}

/** ルートごとに別インスタンスを作る（制限カウンタを共有しない）。 */
const createRateLimit = (): RequestHandler => rateLimit({windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: true, legacyHeaders: false})

/** 認証が有効でトークンが無効なら 401 を返して true。認証 OFF・有効なトークンでは false。 */
async function rejectIfUnauthorized(auth: AuthGate | null | undefined, req: Request, res: Response): Promise<boolean> {
	if (!auth || (await auth.verify(req))) return false
	res.status(401).set("WWW-Authenticate", buildWwwAuthenticate(auth.audience)).json({error: "unauthorized"})
	return true
}

/** `resolveContext` はリクエストごとに呼ぶ。設定が壊れていても /health は 200 を返す。 */
export function createApp(resolveContext: () => ServerContext): Express {
	const app = express()
	const withContext =
		(handle: (context: ServerContext, req: Request, res: Response) => unknown): RequestHandler =>
		async (req, res) => {
			let context: ServerContext
			try {
				context = resolveContext()
			} catch (err) {
				// 原因には秘匿情報がありうるため、サーバーログにだけ出す
				console.error("サーバー設定の構築に失敗しました:", err)
				res.status(500).json({error: "server_misconfigured"})
				return
			}
			await handle(context, req, res)
		}

	app.use(helmet())
	app.use(express.json({limit: "2mb"}))

	app.get("/health", (_req, res) => {
		res.json({status: "ok"})
	})

	app.get(
		"/cron/keepalive",
		withContext(async ({keepalive}, req, res) => {
			if (!keepalive) return res.status(404).json({error: "not_found"})
			if (!bearerMatches(req.headers.authorization, keepalive.secret)) return res.status(401).json({error: "unauthorized"})
			try {
				await keepalive.ping()
				return res.json({status: "ok"})
			} catch (err) {
				console.error("keepalive の ping に失敗しました:", err)
				return res.status(500).json({error: "keepalive_failed"})
			}
		}),
	)

	// claude.ai はパス付きの URL も見に来る
	app.get(
		["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"],
		withContext(({auth}, _req, res) => (auth ? res.json(buildProtectedResourceMetadata(auth)) : res.status(404).json({error: "not_found"}))),
	)

	app.get(
		"/images/:file",
		createRateLimit(),
		withContext(async ({auth, images}, req, res) => {
			if (await rejectIfUnauthorized(auth, req, res)) return
			const file = req.params["file"]
			const pathname = imageFileToPathname(typeof file === "string" ? file : "")
			if (pathname === null || !images?.imageStore) return res.status(404).json({error: "not_found"})
			let stored
			try {
				stored = await images.imageStore.get(pathname)
			} catch (err) {
				console.error("ラベル画像の配信に失敗しました:", err)
				return res.status(500).json({error: "image_delivery_failed"})
			}
			if (stored === null) return res.status(404).json({error: "not_found"})
			res.set({
				"Content-Type": stored.contentType,
				"Content-Length": String(stored.sizeBytes),
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			})
			// 画像全体をメモリに載せずストリーム転送する。クライアント切断時は上流も破棄する
			const upstream = Readable.fromWeb(stored.stream as Parameters<typeof Readable.fromWeb>[0])
			res.on("close", () => upstream.destroy())
			upstream.on("error", err => {
				console.error("ラベル画像の配信に失敗しました:", err)
				res.destroy()
			})
			return upstream.pipe(res)
		}),
	)

	app.post(
		"/mcp",
		createRateLimit(),
		withContext(async ({deps, auth}, req, res) => {
			if (await rejectIfUnauthorized(auth, req, res)) return
			const server = createMcpServer(deps)
			const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined})
			res.on("close", () => {
				void transport.close()
				void server.close()
			})
			await server.connect(transport)
			// express-oauth2-jwt-bearer と MCP SDK が req.auth を別の型で拡張しているため、型だけ合わせる
			return transport.handleRequest(req as unknown as Parameters<typeof transport.handleRequest>[0], res, req.body)
		}),
	)

	return app
}

function buildContext(config: Config): ServerContext {
	const store = createVectorStore(config)
	const common = {taxonomy: JSA_TAXONOMY, allowedImageBaseUrl: config.imageBaseUrl}
	const imageStore = config.blobEnabled ? createBlobImageStore() : null
	return {
		deps: {
			recordWine: createRecordWine({...common, store, imageStore, generateId: randomUUID, now: () => Temporal.Now.instant().toString({smallestUnit: "millisecond"})}),
			previewRecord: input => validateRecordInput(input, common.taxonomy, common.allowedImageBaseUrl),
			getJsaTaxonomy: input => getJsaTaxonomy(input, JSA_TAXONOMY),
			searchWines: createSearchWines({store}),
			getUploadUrl: createGetUploadUrl({imageStore, imageBaseUrl: config.imageBaseUrl}),
			getLabelImage: createGetLabelImage({imageStore, imageBaseUrl: config.imageBaseUrl}),
		},
		auth: config.auth && {verify: createOAuthVerifier(config.auth), ...config.auth},
		images: {imageStore},
		// Upstash の Free プランは無操作が続くと休止し、デプロイも失敗する。存在しない id の読み取りで活動扱いにする
		keepalive: config.cronSecret === null ? null : {secret: config.cronSecret, ping: () => store.fetch("overall", ["keepalive"])},
	}
}

let context: ServerContext | undefined

/** Vercel のエントリポイント。import 時に環境変数が無くてもよいよう、設定は初回のリクエストで読む。 */
const app: Express = createApp(() => (context ??= buildContext(loadConfig())))
export default app

if (import.meta.main) {
	const config = loadConfig()
	context = buildContext(config)
	const server = app.listen(config.port, err => {
		if (err) throw err
		// config は process.env 由来なので、ログには出さず実際の待ち受けポートを使う
		console.log(`wine-record MCP server listening on :${(server.address() as AddressInfo).port}`)
	})
}
