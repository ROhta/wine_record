import {Index} from "@upstash/vector"
import type {Config} from "../config.js"
import type {ExpressionCategory} from "../domain/taxonomy.js"

/** `overall` が正本（全メタデータを持つ）。観点別は表現のテキストだけを持つ。 */
export type Namespace = "overall" | ExpressionCategory

export type Metadata = Record<string, unknown>

export interface UpsertItem {
	id: string
	data: string
	metadata: Metadata
}

export interface FetchedRecord {
	id: string
	metadata: Metadata | null
}

export interface QueryHit {
	id: string
	score: number
}

export interface VectorStore {
	upsert(namespace: Namespace, item: UpsertItem): Promise<void>
	/** バッチ upsert（履歴インポート用。spec 007 research D6）。空配列は no-op。 */
	upsertMany(namespace: Namespace, items: readonly UpsertItem[]): Promise<void>
	/** バッチ削除（インポート取り消し用）。削除できた件数を返す。空配列は no-op で 0。 */
	deleteMany(namespace: Namespace, ids: readonly string[]): Promise<number>
	/** 存在する ID の記録だけを返す（存在しない ID は結果に含まれない）。 */
	fetch(namespace: Namespace, ids: readonly string[]): Promise<FetchedRecord[]>
	query(namespace: Namespace, opts: {data: string; topK: number}): Promise<QueryHit[]>
	scan(namespace: Namespace): Promise<FetchedRecord[]>
}

export function createVectorStore({upstash}: Config): VectorStore {
	const index = new Index(upstash)
	const toRecord = (v: {id: string | number; metadata?: Metadata}): FetchedRecord => ({id: String(v.id), metadata: v.metadata ?? null})
	return {
		async upsert(namespace, item) {
			await index.namespace(namespace).upsert(item)
		},
		async upsertMany(namespace, items) {
			if (items.length === 0) return
			await index.namespace(namespace).upsert([...items])
		},
		async deleteMany(namespace, ids) {
			if (ids.length === 0) return 0
			const {deleted} = await index.namespace(namespace).delete([...ids])
			return deleted
		},
		async fetch(namespace, ids) {
			const res = await index.namespace(namespace).fetch([...ids], {includeMetadata: true})
			return res.filter(v => v !== null).map(toRecord)
		},
		async query(namespace, opts) {
			const res = await index.namespace(namespace).query(opts)
			return res.map(({id, score}) => ({id: String(id), score}))
		},
		async scan(namespace) {
			const out: FetchedRecord[] = []
			let cursor = "0"
			do {
				const res = await index.namespace(namespace).range({cursor, limit: 100, includeMetadata: true})
				out.push(...res.vectors.map(toRecord))
				cursor = String(res.nextCursor || "")
			} while (cursor !== "")
			return out
		},
	}
}
