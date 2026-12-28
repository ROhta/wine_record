import type {AddressInfo} from "node:net"
import {createApp, type ServerContext} from "../../src/server.js"

/** アプリを空きポートで起動する。`await using` で受けると、テストの終わりに閉じる。設定解決の失敗を再現する場合は関数を渡す。 */
export function startApp(context: ServerContext | (() => ServerContext)): AsyncDisposable & {base: string} {
	const server = createApp(typeof context === "function" ? context : () => context).listen(0)
	return {[Symbol.asyncDispose]: () => server[Symbol.asyncDispose](), base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`}
}

export const testIssuer = "https://issuer.example.com"
export const testAudience = "https://wine-record-rohta.vercel.app/mcp"
export const validAuthorization = "Bearer valid-token"

/** `validAuthorization` の提示だけを通す認証ゲート。 */
export function testAuthGate(): NonNullable<ServerContext["auth"]> {
	return {verify: req => Promise.resolve(req.headers.authorization === validAuthorization), issuerBaseUrl: testIssuer, audience: testAudience}
}
