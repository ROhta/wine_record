import {auth} from "express-oauth2-jwt-bearer"
import type {Request, RequestHandler, Response} from "express"

/** リクエストの Bearer トークンが有効かを返す。例外は投げない。 */
export type TokenVerifier = (req: Request) => Promise<boolean>

export function createVerifierFromMiddleware(middleware: RequestHandler): TokenVerifier {
	return req => {
		const {promise, resolve} = Promise.withResolvers<boolean>()
		// このミドルウェアは成否とも next を呼ぶだけで、res には書き込まない。
		const res = {} as Response
		const next = (err?: unknown): void => resolve(err === undefined || err === null)
		Promise.try(() => middleware(req, res, next)).catch(() => resolve(false))
		return promise
	}
}

export function createOAuthVerifier(config: {issuerBaseUrl: string; audience: string}): TokenVerifier {
	return createVerifierFromMiddleware(auth({issuerBaseURL: config.issuerBaseUrl, audience: config.audience}))
}
