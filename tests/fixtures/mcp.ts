import {Client} from "@modelcontextprotocol/sdk/client/index.js"
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js"
import {createMcpServer, type McpServerDeps} from "../../src/server.js"

/** メモリ上でサーバーにつないだ Client を返す。 */
export async function connectClient(deps: McpServerDeps): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
	const client = new Client({name: "contract-test", version: "0.0.0"})
	await Promise.all([client.connect(clientTransport), createMcpServer(deps).connect(serverTransport)])
	return client
}

export function textOf(result: Record<string, unknown>): string {
	return (result["content"] as {text: string}[]).map(c => c.text).join("\n")
}
