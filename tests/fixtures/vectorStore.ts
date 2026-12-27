import type {Metadata, Namespace, QueryHit, UpsertItem, VectorStore} from "../../src/storage/vectorStore.js"

export interface RecordedUpsert {
	namespace: Namespace
	item: UpsertItem
}

export interface RecordedBatchUpsert {
	namespace: Namespace
	items: UpsertItem[]
}

export interface RecordedDelete {
	namespace: Namespace
	ids: string[]
}

/** upsert を記録するフェイク VectorStore。返した `upserts` 配列で副作用を検証できる。 */
export function makeFakeStore(): {store: VectorStore; upserts: RecordedUpsert[]; batchUpserts: RecordedBatchUpsert[]; deletes: RecordedDelete[]} {
	const upserts: RecordedUpsert[] = []
	const batchUpserts: RecordedBatchUpsert[] = []
	const deletes: RecordedDelete[] = []
	const store: VectorStore = {
		upsert: (namespace, item) => {
			upserts.push({namespace, item})
			return Promise.resolve()
		},
		upsertMany: (namespace, items) => {
			if (items.length > 0) batchUpserts.push({namespace, items: [...items]})
			return Promise.resolve()
		},
		deleteMany: (namespace, ids) => {
			if (ids.length > 0) deletes.push({namespace, ids: [...ids]})
			return Promise.resolve(ids.length)
		},
		fetch: () => Promise.resolve([]),
		query: () => Promise.resolve([]),
		scan: () => Promise.resolve([]),
	}
	return {store, upserts, batchUpserts, deletes}
}

/** 検索テスト用フェイクの構成。 */
export interface SearchStoreConfig {
	/** 観点別 namespace の query 結果（id+score）。query は topK 件にスライスして返す。 */
	queryHits?: Partial<Record<Namespace, QueryHit[]>>
	/** id → メタデータ。`overall` の fetch / scan が返す（表示情報・構造条件の源）。 */
	records?: Record<string, Metadata>
}

export function makeSearchStore(config: SearchStoreConfig): VectorStore {
	const hits = config.queryHits ?? {}
	const records = config.records ?? {}
	return {
		upsert: () => Promise.resolve(),
		upsertMany: () => Promise.resolve(),
		deleteMany: (_namespace, ids) => Promise.resolve(ids.length),
		query: (namespace, opts) => Promise.resolve((hits[namespace] ?? []).slice(0, opts.topK)),
		fetch: (_namespace, ids) => Promise.resolve([...ids].map(id => ({id, metadata: records[id] ?? null}))),
		scan: () => Promise.resolve(Object.entries(records).map(([id, metadata]) => ({id, metadata}))),
	}
}

const ALL_NAMESPACES: Namespace[] = ["overall", "appearance", "aroma", "taste"]

/**
 * 状態を持つフェイク VectorStore（インポート実行系のテスト用）。
 * 本番実装と同じく fetch は存在する ID だけを返し、upsert は ID 単位で置き換える。
 * `data` を直接操作して既存記録を仕込んだり、保存結果を検証したりできる。
 */
export interface StatefulStore {
	store: VectorStore
	data: Map<Namespace, Map<string, UpsertItem>>
	batchUpserts: RecordedBatchUpsert[]
	deletes: RecordedDelete[]
}

export function makeStatefulStore(): StatefulStore {
	const data = new Map<Namespace, Map<string, UpsertItem>>(ALL_NAMESPACES.map(ns => [ns, new Map()]))
	const batchUpserts: RecordedBatchUpsert[] = []
	const deletes: RecordedDelete[] = []
	const bucket = (namespace: Namespace): Map<string, UpsertItem> => {
		const found = data.get(namespace)
		if (found === undefined) throw new Error(`未知の namespace: ${namespace}`)
		return found
	}
	const store: VectorStore = {
		upsert: (namespace, item) => {
			bucket(namespace).set(item.id, item)
			return Promise.resolve()
		},
		upsertMany: (namespace, items) => {
			if (items.length === 0) return Promise.resolve()
			batchUpserts.push({namespace, items: [...items]})
			for (const item of items) bucket(namespace).set(item.id, item)
			return Promise.resolve()
		},
		deleteMany: (namespace, ids) => {
			if (ids.length === 0) return Promise.resolve(0)
			deletes.push({namespace, ids: [...ids]})
			let deleted = 0
			for (const id of ids) if (bucket(namespace).delete(id)) deleted += 1
			return Promise.resolve(deleted)
		},
		fetch: (namespace, ids) =>
			Promise.resolve(
				[...ids].flatMap(id => {
					const item = bucket(namespace).get(id)
					return item === undefined ? [] : [{id, metadata: item.metadata}]
				}),
			),
		query: () => Promise.resolve([]),
		scan: namespace => Promise.resolve([...bucket(namespace).values()].map(item => ({id: item.id, metadata: item.metadata}))),
	}
	return {store, data, batchUpserts, deletes}
}
