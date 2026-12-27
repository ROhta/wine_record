import {fmt, lint} from "@rohta/toolchain-config/vite"
import {defineConfig} from "vite-plus"

export default defineConfig({
	lint: {
		...lint,
		ignorePatterns: [...lint.ignorePatterns, "dist/**", "coverage/**", ".specify/**", ".semgrep/**"],
		overrides: [
			{
				files: ["src/**/*.ts", "tests/**/*.ts"],
				env: {
					es2026: true,
					node: true,
				},
			},
		],
	},
	fmt: {
		...fmt,
		ignorePatterns: [...fmt.ignorePatterns, "dist/", "coverage/", ".specify/", "specs/", "docs/", "iac/", "data/", "*.md"],
	},
	build: {
		// 本番は Vercel のバックエンド検出が src/server.ts を直接バンドルする。
		// この build はローカル起動（node dist/server.js）と CI ゲート用で、
		// 宣言ファイルの利用者はいないため生成しない。依存は external のまま。
		ssr: "src/server.ts",
		outDir: "dist",
		target: "node26",
		sourcemap: true,
		minify: false,
	},
	test: {
		globals: true,
		environment: "node",
		include: ["tests/**/*.test.ts"],
	},
	staged: {
		"*.{ts,mjs,cjs}": ["vp lint --fix", "vp fmt"],
		"*.{json,md,yml,yaml}": "vp fmt",
	},
})
