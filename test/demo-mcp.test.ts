import { expect, test } from "vitest";
import { setupText } from "../examples/demo-site/demo-mcp-setup.js";

test("the setup text quotes full paths for Claude Code, and gives Claude Desktop the same ones", () => {
  const node = "C:\\Program Files\\nodejs\\node.exe";
  const script = "C:\\Users\\Ann Lee\\lempuyang\\build\\examples\\demo-site\\demo-mcp.js";
  const text = setupText(node, script);
  expect(text.split("\n")).toContain(`claude mcp add demo-invoices "${node}" "${script}"`);
  const json = JSON.parse(text.slice(text.indexOf("\n{")));
  expect(json).toEqual({ mcpServers: { "demo-invoices": { command: node, args: [script] } } });
});
