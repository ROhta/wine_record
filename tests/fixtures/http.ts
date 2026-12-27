import type {AddressInfo} from "node:net"
import {createApp, type ServerContext} from "../../src/server.js"

/** アプリを空きポートで起動する。`await using` で受けると、テストの終わりに閉じる。 */
export function startApp(context: ServerContext): AsyncDisposable & {base: string} {
	const server = createApp(() => context).listen(0)
	return {[Symbol.asyncDispose]: () => server[Symbol.asyncDispose](), base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`}
}
