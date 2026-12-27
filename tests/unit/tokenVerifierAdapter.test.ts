import {describe, it, expect} from "vite-plus/test"
import type {Request, RequestHandler} from "express"
import {createVerifierFromMiddleware} from "../../src/auth/tokenVerifier.js"

describe("createVerifierFromMiddleware", () => {
	it.each<[string, RequestHandler, boolean]>([
		["next()", (_req, _res, next) => next(), true],
		["next(err)", (_req, _res, next) => next(new Error("invalid token")), false],
		["reject", () => Promise.reject(new Error("boom")), false],
		[
			"同期 throw",
			() => {
				throw new Error("boom")
			},
			false,
		],
	])("ミドルウェアの %s を例外なしで結果に変換する", async (_label, middleware, expected) => {
		expect(await createVerifierFromMiddleware(middleware)({headers: {}} as Request)).toBe(expected)
	})
})
