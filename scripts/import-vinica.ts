import {readFile, writeFile} from "node:fs/promises"
import {runImportCli} from "../src/import/importCli.js"
import {createVectorStore} from "../src/storage/vectorStore.js"

/**
 * vinica 履歴インポート CLI の入口（spec 007、contracts/import-cli.md）。
 * 引数解析・表示・モード振り分けは src/import/importCli.ts、計画生成と実行は
 * src/import/ の各モジュールが担う。ここでは実ファイル・環境変数・標準出力を渡すだけ。
 * 既定は dry-run（書き込みなし）で、本番書き込みは --apply の明示必須。
 * 認証情報は環境変数からのみ読み、表示しない（FR-010）。
 */
process.exitCode = await runImportCli(process.argv.slice(2), {
	env: process.env,
	readFile: path => readFile(path),
	writeFile: (path, contents) => writeFile(path, contents, "utf8"),
	createStore: createVectorStore,
	stdout: line => console.log(line),
	stderr: line => console.error(line),
})
