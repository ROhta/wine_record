import {POSTS_COLUMNS, type PostsRow} from "../../src/import/postsRow.js"

/** 合成 posts 行。全カラム空文字を土台に、最小の妥当行を既定とし、個別カラムだけ差し替えて使う。 */
export function makePostsRow(overrides: Partial<PostsRow> = {}): PostsRow {
	const row = Object.fromEntries(POSTS_COLUMNS.map(column => [column, ""])) as PostsRow
	return {
		...row,
		投稿日時: "2024/01/15 21:30",
		"ワイン名(名称1)": "テストワイン",
		スタイル: "赤ワイン",
		評価: "3",
		飲んだ日: "2024-01-15",
		...overrides,
	}
}
