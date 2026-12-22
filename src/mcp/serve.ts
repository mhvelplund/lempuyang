import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { Writable } from "node:stream";
import type { ApiSession } from "../create-api.js";
import type { Tools } from "./describe-tools.js";
import { ToolHost, type ServeMcpOptions } from "./server.js";

/** Serves the tools over standard input and output. Resolves when the connection has ended and the browser is closed. */
export async function serveMcp<A extends object>(
  api: A & ApiSession,
  tools: Tools<A>,
  options: ServeMcpOptions,
): Promise<void> {
  const host = new ToolHost<A>(api, tools, options);
  // <dc stdout-is-the-protocol>
  const original = process.stdout.write;
  const write = original.bind(process.stdout);
  const protocol = new Writable({ write: (chunk, _encoding, done) => void write(chunk, done) });
  process.stdout.write = process.stderr.write.bind(process.stderr);
  // </dc stdout-is-the-protocol>
  // A client that has gone away is noticed through standard input.
  const ignore = () => {};
  process.stdout.on("error", ignore);
  process.stderr.on("error", ignore);
  try {
    await new Promise<void>((resolve, reject) => {
      const transport = new StdioServerTransport(process.stdin, protocol);
      serveStdio(() => host.createServer(), {
        transport,
        onerror: (error) => process.stderr.write(`MCP: ${error.message}\n`),
      });
      const closed = transport.onclose;
      transport.onclose = () => {
        closed?.();
        host.stop().then(resolve, reject);
      };
    });
  } finally {
    process.stdout.write = original;
    process.stdout.off("error", ignore);
    process.stderr.off("error", ignore);
  }
}
