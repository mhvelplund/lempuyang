#!/usr/bin/env node
import { parseArgs } from "node:util";
import { defaultPlatform, type Platform } from "../platform/index.js";
import { AccountStore } from "../store/account.js";
import { deleteCredentials, listCredentials, setCredentials } from "./credentials.js";
import { processTerminal, type Terminal } from "./prompt.js";
import { vaultCommand } from "./vault.js";

const USAGE = `Usage:
  lempuyang credentials set <site> [--account <name>]
  lempuyang credentials list
  lempuyang credentials delete <site> [--account <name>]
  lempuyang vault create
  lempuyang vault unlock
  lempuyang vault lock`;

function parse(args: string[]) {
  try {
    return parseArgs({ args, allowPositionals: true, options: { account: { type: "string" } } });
  } catch {
    return null;
  }
}

export async function runCli(args: string[], platform: Platform, terminal: Terminal): Promise<number> {
  const parsed = parse(args);
  const [group, command, site, ...extra] = parsed?.positionals ?? [];
  const account = parsed?.values.account;

  if (group === "credentials" && extra.length === 0) {
    if (command === "list" && site === undefined && account === undefined) {
      return listCredentials(platform, terminal);
    }
    if ((command === "set" || command === "delete") && site && account !== "") {
      const store = new AccountStore(platform, site, account ?? "default");
      return command === "set" ? setCredentials(store, terminal) : deleteCredentials(store, terminal);
    }
  }
  if (group === "vault" && site === undefined && account === undefined) {
    if (command === "create" || command === "unlock" || command === "lock") {
      return vaultCommand(command, platform, terminal);
    }
  }
  terminal.printError(USAGE);
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = await runCli(process.argv.slice(2), defaultPlatform(), processTerminal);
  } catch (error) {
    processTerminal.printError(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
