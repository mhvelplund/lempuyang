import { fileURLToPath } from "node:url";

/** How to connect the demo's MCP server, with full paths: an assistant may start it anywhere, without mise's PATH. */
export function setupText(node: string, script: string, platform: NodeJS.Platform = process.platform): string {
  const settings =
    platform === "linux" ? "~/.config/Claude/claude_desktop_config.json" : "%APPDATA%\\Claude\\claude_desktop_config.json";
  const desktop = { mcpServers: { "demo-invoices": { command: node, args: [script] } } };
  return [
    "Claude Code:",
    `claude mcp add demo-invoices "${node}" "${script}"`,
    "",
    `Claude Desktop, in ${settings}:`,
    JSON.stringify(desktop, null, 2),
  ].join("\n");
}

if (import.meta.main) {
  console.log(setupText(process.execPath, fileURLToPath(new URL("demo-mcp.js", import.meta.url))));
}
