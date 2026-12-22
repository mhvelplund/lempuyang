import { fileURLToPath } from "node:url";

/** How to connect the demo's MCP server, with full paths: an assistant may start it anywhere, without mise's PATH. */
export function setupText(node: string, script: string): string {
  const desktop = { mcpServers: { "demo-invoices": { command: node, args: [script] } } };
  return [
    "Claude Code:",
    `claude mcp add demo-invoices "${node}" "${script}"`,
    "",
    "Claude Desktop, in %APPDATA%\\Claude\\claude_desktop_config.json:",
    JSON.stringify(desktop, null, 2),
  ].join("\n");
}

if (import.meta.main) {
  console.log(setupText(process.execPath, fileURLToPath(new URL("demo-mcp.js", import.meta.url))));
}
