import {createHash, randomUUID, timingSafeEqual} from "node:crypto"
import express from "express"
import {rateLimit} from "express-rate-limit"
import helmet from "helmet"
import {z} from "zod"
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js"
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import type {CallToolResult} from "@modelcontextprotocol/sdk/types.js"
import {loadConfig, type Config} from "./config.js"
import {parseTaxonomy} from "./domain/taxonomyLoader.js"
// 実行時の fs 読み込みはサーバーレスの関数バンドルに同梱されない（ENOENT）ため、import でバンドルへ取り込む。
import rawTaxonomy from "./data/jsa-taxonomy.json" with {type: "json"}
import {createVectorStore, type VectorStore} from "./storage/vectorStore.js"
import {createRecordWine, type RecordWineResult} from "./tools/recordWine.js"
import {createPreviewRecord, type PreviewRecordResult} from "./tools/previewRecord.js"
import {createGetJsaTaxonomy, type GetJsaTaxonomyResult} from "./tools/getJsaTaxonomy.js"
import {createSearchWines, type SearchResult} from "./search/searchWines.js"
import {regionToParts} from "./domain/region.js"
import {WINE_STYLE_LABELS} from "./domain/wineRecord.js"
import {EXPRESSION_CATEGORIES, type ExpressionCategory} from "./domain/taxonomy.js"
import type {FieldError} from "./domain/recordInput.js"
import {type TokenVerifier, createOAuthVerifier} from "./auth/tokenVerifier.js"
import {buildProtectedResourceMetadata, resourceMetadataUrl} from "./auth/protectedResourceMetadata.js"
import {buildWwwAuthenticate} from "./auth/wwwAuthenticate.js"

/**
 * 認証ゲートの依存（OAuth 2.1 リソースサーバー）。`verifier` でトークンを検証し、
 * `issuerBaseUrl`/`audience` から RFC 9728 メタデータと WWW-Authenticate を生成する。
 * テストはフェイク verifier を注入、本番は config.auth から createOAuthVerifier を注入。
 */
export interface AuthGate {
	verifier: TokenVerifier
	issuerBaseUrl: string
	audience: string
}

/**
 * Upstash 休止防止 cron の依存。Upstash Vector の Free プランは無操作が続くとインデックスを
 * 休止させ、休止中は Vercel のデプロイが "Resource provisioning failed" で失敗する。
 * Vercel Cron が `Authorization: Bearer <secret>` 付きで GET /cron/keepalive を叩き、`ping` で
 * 軽い読み取りを 1 回流して「活動あり」にする。
 */
export interface KeepaliveGate {
	secret: string
	ping: () => Promise<void>
}

/**
 * MCP サーバーの依存。MCP 層は「ツール契約 ⇄ ドメイン結果」の変換だけを担い、
 * 永続化やタクソノミーには直接依存しない（ハンドラ越しに注入）。
 */
export interface McpServerDeps {
	recordWine: (input: unknown) => Promise<RecordWineResult>
	/** preview_record: 下書きを正規化・検証して「保存される内容」を返す（読み取り専用）。 */
	previewRecord: (input: unknown) => PreviewRecordResult
	/** get_jsa_taxonomy: 表現選択の語彙を color 別・カテゴリ別に返す（読み取り専用・US2）。 */
	getJsaTaxonomy: (input: unknown) => GetJsaTaxonomyResult
	/** search_wines: 観点独立の意味検索＋構造的絞り込み（読み取り専用・004）。 */
	searchWines: (input: unknown) => Promise<SearchResult>
}

/**
 * record_wine の入力スキーマ（構造ゲート）。
 * 業務ルール（語彙照合・年範囲・URL 許可・name/color 必須）は `validateRecordInput` 一本に集約するため、
 * ここは寛容に（全フィールド optional/nullable）保ち、未知キー除去で正当な値が落ちないよう全フィールドを列挙する。
 * 必須・許容値の意図は description でクライアント（LLM）に伝える。
 */
const recordWineInputSchema = {
	name: z.string().optional().describe("ワイン名（必須・非空）"),
	color: z.string().optional().describe('"white" または "red"（style 指定時は省略可。その場合は style から導出する）'),
	producer: z.string().nullish().describe("生産者（任意）"),
	region: z
		.object({
			country: z.string().nullish(),
			region: z.string().nullish(),
			subregion: z.string().nullish(),
			commune: z.string().nullish(),
		})
		.nullish()
		.describe("産地（国/地方/小地区/村。階層・任意）"),
	vintage: z.union([z.number(), z.string()]).nullish().describe('収穫年 / "NV" / null'),
	importer: z.string().nullish().describe("輸入者（任意）"),
	store: z.string().nullish().describe("購入店（任意）"),
	appearanceTerms: z.array(z.string()).optional().describe("外観の表現（JSA 語彙内のみ）"),
	aromaTerms: z.array(z.string()).optional().describe("香りの表現（JSA 語彙内のみ）"),
	tasteTerms: z
		.array(z.union([z.string(), z.object({subcategory: z.string(), term: z.string()})]))
		.optional()
		.describe("味わいの表現（JSA 語彙内のみ。文字列、またはサブカテゴリを特定する {subcategory, term} 形式）"),
	imageUrl: z.string().nullish().describe("ラベル画像 URL（自ストレージの https のみ・任意）"),
	style: z.string().nullish().describe("スタイル（任意）: red / white / rose / sparkling-white / sparkling-rose / sparkling-red / fortified / flavored"),
	grapeVarieties: z
		.array(z.object({nameEn: z.string().nullish(), nameJa: z.string().nullish()}))
		.nullish()
		.describe("品種（任意・最大 5 件。英名 nameEn / 日本語名 nameJa の少なくとも一方）"),
	rating: z.number().nullish().describe("評価（任意。0〜5 の 0.5 刻み）"),
	alcoholPercent: z.number().nullish().describe("アルコール度数 %（任意。0 超 100 以下）"),
	drankAt: z.string().nullish().describe("飲んだ日（任意。YYYY-MM-DD）"),
	purchasedAt: z.string().nullish().describe("買った日（任意。YYYY-MM-DD）"),
	drankPlace: z.string().nullish().describe("飲んだ場所（任意）"),
	impression: z.string().nullish().describe("飲んだ感想（任意）"),
	memo: z.string().nullish().describe("メモ（任意）"),
	nameAlt: z.string().nullish().describe("ワイン名の別表記（任意）"),
	producerAlt: z.string().nullish().describe("生産者の別表記（任意）"),
	tasteStages: z
		.object({
			volume: z.string().nullish(),
			sweetness: z.string().nullish(),
			fruitiness: z.string().nullish(),
			astringency: z.string().nullish(),
			acidity: z.string().nullish(),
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

/** カテゴリ → 日本語ラベル（get_jsa_taxonomy のテキスト整形用）。 */
const CATEGORY_LABELS: Record<ExpressionCategory, string> = {
	appearance: "外観",
	aroma: "香り",
	taste: "味わい",
}

/**
 * 検証エラーを MCP の CallToolResult に整形する（3ツール共通）。
 * isError を立て、人間可読の text（field: message）と機械可読の structuredContent（{errors}）の
 * 両方で「どこがなぜ不正か」を返す。成功時の structuredContent と形が混ざらないよう errors のみを載せる。
 */
function errorResult(errors: FieldError[]): CallToolResult {
	return {
		isError: true,
		content: [{type: "text", text: errors.map(e => `${e.field}: ${e.message}`).join("\n")}],
		structuredContent: {errors},
	}
}

/**
 * MCP サーバーを生成し、ツールを登録する。
 * 現状は record_wine / preview_record / get_jsa_taxonomy（get_upload_url は後続フェーズ）。
 */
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
		async (args): Promise<CallToolResult> => {
			const result = await deps.recordWine(args)
			if (result.ok) {
				const payload = {wineId: result.wineId, recordedAt: result.recordedAt}
				return {
					content: [{type: "text", text: JSON.stringify(payload)}],
					structuredContent: payload,
				}
			}
			// 検証失敗: 保存せず、どのフィールドがなぜ不正かをフィールド別に返す。
			return errorResult(result.errors)
		},
	)

	// preview_record: 保存前にユーザーへ「保存される内容」を提示する読み取り専用ツール（FR-003）。
	server.registerTool(
		"preview_record",
		{
			title: "記録内容をプレビュー（保存しない）",
			description: "抽出した下書きを正規化・検証し、保存される内容をテキストで返す（読み取り専用・保存しない）。" + "record_wine の前にこれで内容を提示し、ユーザーの明示承認を得ること。" + "拡張項目・style から導出された color・変換後の JSA タグに加え、変換できなかった段階表現・香りの語は未変換一覧として提示する。",
			inputSchema: recordWineInputSchema,
		},
		async (args): Promise<CallToolResult> => {
			const result = deps.previewRecord(args)
			if (!result.ok) {
				return errorResult(result.errors)
			}
			const p = result.preview
			const region = regionToParts(p.region).join(" > ") || "—"
			const varieties = p.grapeVarieties.map(v => [v.nameEn, v.nameJa].filter((x): x is string => x !== null).join(" / ")).join(", ")
			const lines = [
				"以下の内容で保存します。誤りがあれば修正を指示してください。承認する場合のみ record_wine を呼びます。",
				`名前: ${p.name}${p.nameAlt !== null ? `（別表記: ${p.nameAlt}）` : ""}`,
				`色: ${p.color}`,
				`スタイル: ${p.style === null ? "—" : WINE_STYLE_LABELS[p.style]}`,
				`生産者: ${p.producer ?? "—"}${p.producerAlt !== null ? `（別表記: ${p.producerAlt}）` : ""}`,
				`産地: ${region}`,
				`ヴィンテージ: ${p.vintage ?? "—"}`,
				`品種: ${varieties || "—"}`,
				`評価: ${p.rating ?? "—"}`,
				`アルコール度数: ${p.alcoholPercent === null ? "—" : `${String(p.alcoholPercent)}%`}`,
				`輸入者: ${p.importer ?? "—"}`,
				`購入店: ${p.store ?? "—"}`,
				`買った日: ${p.purchasedAt ?? "—"}`,
				`飲んだ日: ${p.drankAt ?? "—"}`,
				`飲んだ場所: ${p.drankPlace ?? "—"}`,
				`外観: ${p.appearanceTerms.join(", ") || "—"}`,
				`香り: ${p.aromaTerms.join(", ") || "—"}`,
				`味わい: ${p.tasteTerms.join(", ") || "—"}`,
				`感想: ${p.impression ?? "—"}`,
				`メモ: ${p.memo ?? "—"}`,
				`画像: ${p.imageUrl ?? "—"}`,
			]
			if (result.unconverted.length > 0) {
				lines.push("未変換（JSA 語彙へ変換できず保存されません）:")
				for (const u of result.unconverted) {
					const reason = u.reason === "superseded-by-explicit" ? "明示指定を優先" : "対応する JSA 語彙なし"
					lines.push(`- ${u.field}: ${u.value}（${reason}）`)
				}
			}
			return {content: [{type: "text", text: lines.join("\n")}], structuredContent: {preview: p, unconverted: result.unconverted}}
		},
	)

	// get_jsa_taxonomy: 表現選択の語彙を color 別・カテゴリ別に返す（読み取り専用・US2）。
	// リモート HTTP では確認ウィジェットが使えないため、モデルがこの語彙をテキストで提示し、
	// ユーザーがチャットで選択する（research.md R5）。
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
		async (args): Promise<CallToolResult> => {
			const result = deps.getJsaTaxonomy(args)
			if (!result.ok) {
				return errorResult(result.errors)
			}
			const v = result.value
			const lines: string[] = [`JSA テイスティング用語（${v.color} / version ${v.version}）`]
			for (const c of EXPRESSION_CATEGORIES) {
				const groups = v[c]
				if (groups === undefined) continue
				lines.push(`\n【${CATEGORY_LABELS[c]}】`)
				for (const g of groups) lines.push(`- ${g.name}（目安 ${g.selectCount} 個）: ${g.terms.join(" / ")}`)
			}
			return {content: [{type: "text", text: lines.join("\n")}], structuredContent: {...v}}
		},
	)

	// search_wines: 観点独立の意味検索＋構造的絞り込み（読み取り専用・004）。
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
				region: z.object({country: z.string().nullish(), region: z.string().nullish(), subregion: z.string().nullish(), commune: z.string().nullish()}).nullish().describe("産地の構造的絞り込み（階層・任意・exact 一致）"),
				vintage: z.union([z.number(), z.string()]).nullish().describe('ヴィンテージの絞り込み（収穫年 / "NV" / null・任意）'),
				color: z.string().optional().describe('色の絞り込み（"white" または "red"・任意）'),
				grapeVariety: z.string().optional().describe("品種の絞り込み（英名・日本語名と exact 一致・英名は大文字小文字無視・任意）"),
				style: z.string().optional().describe("スタイルの絞り込み（red / white / rose / sparkling-white / sparkling-rose / sparkling-red / fortified / flavored・任意）"),
				minRating: z.number().optional().describe("評価下限（0〜5・評価なしの記録は除外・任意）"),
				drankPlace: z.string().optional().describe("飲んだ場所の絞り込み（exact 一致・任意）"),
				weights: z.object({appearance: z.number().optional(), aroma: z.number().optional(), taste: z.number().optional(), overall: z.number().optional()}).nullish().describe("観点と overall の重み（各 > 0・未指定は均等）"),
				limit: z.number().optional().describe("返却件数上限（≥1・既定 10）"),
			},
		},
		async (args): Promise<CallToolResult> => {
			const result = await deps.searchWines(args)
			if (!result.ok) {
				return errorResult(result.errors)
			}
			const items = result.items
			if (items.length === 0) {
				return {content: [{type: "text", text: "該当するワインは見つかりませんでした。"}], structuredContent: {items}}
			}
			const lines = items.map((it, i) => {
				const region = regionToParts(it.region).join(" > ") || "—"
				const head = `${String(i + 1)}. ${it.name ?? "—"}${it.producer !== null ? `（${it.producer}）` : ""} / ${region} / ${it.vintage ?? "—"} / ${it.color ?? "—"}`
				if (it.score === undefined) return head
				const breakdown = [
					...EXPRESSION_CATEGORIES.map(c => {
						const s = it.aspectScores?.[c]
						return s === undefined ? null : `${CATEGORY_LABELS[c]} ${s.toFixed(3)}`
					}),
					it.overallScore === undefined ? null : `全体 ${it.overallScore.toFixed(3)}`,
				]
					.filter((x): x is string => x !== null)
					.join("・")
				return `${head} — スコア ${it.score.toFixed(3)}${breakdown !== "" ? `（${breakdown}）` : ""}`
			})
			return {content: [{type: "text", text: [`${String(items.length)} 件ヒット`, ...lines].join("\n")}], structuredContent: {items}}
		},
	)

	return server
}

/**
 * 依存・設定の遅延構築を実行し、失敗時は原因をサーバーログにのみ出して 500 を送る。
 * 構築失敗の原因（トークン等の秘匿情報を含みうる）はクライアントに返さず汎用エラーに丸める。
 * 戻り値は判別可能ユニオン: `{ok:false}` は「500 を送信済み」を表す（呼び出し側は早期離脱するだけ）。
 * `resolve` が正当に `null` を返す場合（認証 OFF）と区別するため、`T | null` の番兵は使わない。
 */
function resolveOrFail<T>(resolve: () => T, res: express.Response, logMsg: string): {ok: true; value: T} | {ok: false} {
	try {
		return {ok: true, value: resolve()}
	} catch (err) {
		console.error(logMsg, err)
		res.status(500).json({error: "server_misconfigured"})
		return {ok: false}
	}
}

/**
 * Express アプリを生成する。Helmet でセキュアヘッダを既定適用（憲章 Security）。
 * `resolveDeps` は /mcp 受信時に呼んで依存を解決する（直接注入なら定数を返すだけ、
 * サーバーレスでは初回に config/Upstash を遅延構築する）。/health は依存に一切触れない
 * liveness プローブとし、設定欠落でも 200 を返す（起動可否と設定可否を切り分けるため）。
 */
function buildExpressApp(resolveDeps: () => McpServerDeps, resolveAuth: () => AuthGate | null, resolveKeepalive: () => KeepaliveGate | null): express.Express {
	const app = express()
	const mcpRateLimit = rateLimit({
		windowMs: 15 * 60 * 1000,
		limit: 100,
		standardHeaders: true,
		legacyHeaders: false,
	})
	app.use(helmet())
	app.use(express.json())

	app.get("/health", (_req, res) => {
		res.json({status: "ok"})
	})

	// Upstash 休止防止（Vercel Cron 専用）。OAuth ゲートとは独立し、CRON_SECRET の Bearer のみで認可する。
	// 未設定なら 404（fail-closed）。ping 失敗の原因（秘匿情報を含みうる）はサーバーログにのみ出す。
	app.get("/cron/keepalive", async (req, res) => {
		const gate = resolveOrFail(resolveKeepalive, res, "keepalive 設定の構築に失敗しました:")
		if (!gate.ok) return
		if (gate.value === null) {
			res.status(404).json({error: "not_found"})
			return
		}
		if (!bearerMatches(req.headers.authorization, gate.value.secret)) {
			res.status(401).json({error: "unauthorized"})
			return
		}
		try {
			await gate.value.ping()
			res.json({status: "ok"})
		} catch (err) {
			console.error("keepalive の ping に失敗しました:", err)
			res.status(500).json({error: "keepalive_failed"})
		}
	})

	// RFC 9728 Protected Resource Metadata（認証外・公開）。認証 OFF なら 404。
	// claude.ai は WWW-Authenticate に加え、パス付き fallback も probe するため両方を配信する。
	const serveMetadata = (_req: express.Request, res: express.Response): void => {
		const gate = resolveOrFail(resolveAuth, res, "認証設定の構築に失敗しました:")
		if (!gate.ok) return
		if (gate.value === null) {
			res.status(404).json({error: "not_found"})
			return
		}
		res.json(buildProtectedResourceMetadata(gate.value))
	}
	app.get("/.well-known/oauth-protected-resource", serveMetadata)
	app.get("/.well-known/oauth-protected-resource/mcp", serveMetadata)

	// Streamable HTTP（ステートレス: リクエストごとに transport / server を生成。依存は共有）
	app.post("/mcp", mcpRateLimit, async (req, res) => {
		const gate = resolveOrFail(resolveAuth, res, "認証設定の構築に失敗しました:")
		if (!gate.ok) return
		// 認証ゲート: ON なら Bearer トークンを検証。未認証/無効は依存を構築せず 401 で弾く。
		if (gate.value !== null) {
			const verdict = await gate.value.verifier.verify(req)
			if (!verdict.ok) {
				res
					.status(401)
					.set("WWW-Authenticate", buildWwwAuthenticate(resourceMetadataUrl(gate.value.audience)))
					.json({error: "unauthorized"})
				return
			}
		}
		// 設定欠落・タクソノミー未同梱など依存構築の失敗は、原因をサーバーログにのみ出し（秘匿情報を
		// 漏らさないため）、クライアントには汎用 500 を返す（resolveOrFail が送出済み）。
		const resolved = resolveOrFail(resolveDeps, res, "MCP 依存の構築に失敗しました:")
		if (!resolved.ok) return
		const deps = resolved.value
		const server = createMcpServer(deps)
		const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined})
		res.on("close", () => {
			void transport.close()
			void server.close()
		})
		await server.connect(transport)
		// MCP SDK と express-oauth2-jwt-bearer がともに Express.Request.auth を異なる型で
		// 拡張するため、ここで req の型衝突が起きる。MCP 側の req.auth は本サーバーでは未使用なので、
		// handleRequest が期待する型へ型のみキャストする（実行時の req はそのまま）。
		await transport.handleRequest(req as unknown as Parameters<typeof transport.handleRequest>[0], res, req.body)
	})

	return app
}

/**
 * Express アプリを生成する（依存を直接注入。テスト・ローカル起動用）。
 * `auth` を渡すと認証ゲートが有効になる（省略時は認証 OFF＝従来どおり通過）。
 */
export function createApp(deps: McpServerDeps, auth?: AuthGate, keepalive?: KeepaliveGate): express.Express {
	return buildExpressApp(
		() => deps,
		() => auth ?? null,
		() => keepalive ?? null,
	)
}

/**
 * `Authorization` が `Bearer <secret>` と一致するかを定数時間で比較する（タイミング攻撃対策）。
 * 固定長の SHA-256 ダイジェスト同士を比べ、秘密の長さで比較経路が分岐しないようにする。
 */
function bearerMatches(header: string | undefined, secret: string): boolean {
	const digest = (v: string): Buffer => createHash("sha256").update(v).digest()
	return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`))
}

/**
 * サーバーレス用 Express アプリ。依存（config/Upstash/タクソノミー/認証）は初回リクエスト時に
 * 遅延構築・memo 化する。import 時に loadConfig を呼ばないため、env 無しのテスト環境でも安全。
 */
function createServerlessApp(): express.Express {
	let cached: ServerContext | undefined
	const resolve = (): ServerContext => (cached ??= buildContext(loadConfig()))
	return buildExpressApp(
		() => resolve().deps,
		() => resolve().auth,
		() => resolve().keepalive,
	)
}

/** 実依存（Upstash / タクソノミー）を構築して返す。store と taxonomy は一度だけ生成し共有する。 */
function buildDeps(config: Config, store: VectorStore): McpServerDeps {
	const taxonomy = parseTaxonomy(rawTaxonomy)
	const recordWine = createRecordWine({
		taxonomy,
		store,
		allowedImageBaseUrl: config.r2.publicBaseUrl,
		generateId: () => randomUUID(),
		now: () => new Date().toISOString(),
	})
	const previewRecord = createPreviewRecord({
		taxonomy,
		allowedImageBaseUrl: config.r2.publicBaseUrl,
	})
	const getJsaTaxonomy = createGetJsaTaxonomy({taxonomy})
	const searchWines = createSearchWines({store})
	return {recordWine, previewRecord, getJsaTaxonomy, searchWines}
}

interface ServerContext {
	deps: McpServerDeps
	auth: AuthGate | null
	keepalive: KeepaliveGate | null
}

/**
 * config から MCP 依存・認証ゲート・keepalive を構築する（認証は config.auth、keepalive は
 * config.cronSecret があるときのみ）。store は MCP 依存と keepalive で共有する。
 */
function buildContext(config: Config): ServerContext {
	const store = createVectorStore(config)
	const deps = buildDeps(config, store)
	const auth: AuthGate | null = config.auth ? {verifier: createOAuthVerifier(config.auth), issuerBaseUrl: config.auth.issuerBaseUrl, audience: config.auth.audience} : null
	return {deps, auth, keepalive: buildKeepalive(config, store)}
}

/** CRON_SECRET があるときだけ keepalive を構築する（無ければ null = /cron/keepalive は 404）。 */
function buildKeepalive(config: Config, store: VectorStore): KeepaliveGate | null {
	if (!config.cronSecret) return null
	// 存在しない id の fetch は空を返すだけの読み取り。Upstash の REQUESTS に 1 件計上され活動扱いになる想定
	// （本番の cron 実行後に REQUESTS の増加で確認する。増えなければ range/query に切り替える）。
	return {secret: config.cronSecret, ping: () => store.fetch("overall", ["keepalive"]).then(() => undefined)}
}

/**
 * Vercel のサーバーレスエントリポイント。Vercel のバックエンド検出が src/server.ts を
 * ルートエントリに選ぶため、ここで Express アプリを default export する
 * （https://vercel.com/docs/frameworks/backend/express）。全パスがこの関数に入り、
 * Express が /mcp・/health を内部ルーティングする。ローカル起動は下の start()。
 */
export default createServerlessApp()

/** サーバーを起動する。認証ゲート・keepalive とも config から構築する（サーバーレスと同一）。 */
export function start(): void {
	const config = loadConfig()
	const {deps, auth, keepalive} = buildContext(config)
	const app = createApp(deps, auth ?? undefined, keepalive ?? undefined)
	app.listen(config.port, () => {
		console.log(`wine-record MCP server listening on :${config.port}`)
	})
}

// 直接実行された場合のみ起動（`vpx --watch src/server.ts` / `node dist/server.js`）
if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
	start()
}
