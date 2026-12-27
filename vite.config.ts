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
		// ローカル起動と CI 用。本番は Vercel が src/server.ts を直接バンドルする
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
