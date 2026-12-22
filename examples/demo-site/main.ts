import { DEMO_SEED, startDemoSite, type DemoMode } from "./server.js";

const MODES = ["totp", "approval", "sent-code", "challenge"] as const;

const args = process.argv.slice(2);
const mode: DemoMode | undefined = MODES.find((name) => args[0] === `--${name}`);
if (args.length > (mode ? 1 : 0)) {
  console.error(`Usage: mise run demo-site [-- ${MODES.map((name) => `--${name}`).join(" | ")}]`);
  process.exit(2);
}

const site = await startDemoSite({
  port: 4717,
  ...(mode && { mode }),
  onCode: (code) => console.log(`Message to your phone: ${code}`),
});
console.log(`Demo site at ${site.url}`);
if (mode === "totp") console.log(`TOTP seed: ${DEMO_SEED}`);
if (mode === "approval") console.log(`Phone: ${site.url}/__phone`);
