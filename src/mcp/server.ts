import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { ApiSession } from "../create-api.js";
import { credentialsCommand, LempuyangError } from "../errors.js";
import { CallAbandonedError, controlOf, type ApiControl } from "../scoped.js";
import * as answers from "./answers.js";
import { checkNames, SIGN_IN, type Tool, type Tools } from "./describe-tools.js";
import { approvalsOf, type Approvals } from "./prompts.js";

export interface ServeMcpOptions {
  name: string;
  /** Offer the tools with effect "changes". Default false. */
  allowChanges?: boolean;
  /** Longest result, in characters of JSON. Default 40,000. */
  maxResultChars?: number;
}

/** How long a call waits for an approval that was already asked for when it arrived. */
const APPROVAL_GRACE_MS = 5000;

const toStandardError = (text: string) => void process.stderr.write(`${text}\n`);

const content = (...texts: string[]): CallToolResult => ({
  content: texts.map((text) => ({ type: "text", text })),
});
const failed = (...sentences: string[]): CallToolResult => ({ ...content(sentences.join(" ")), isError: true });

/** An API's tools and what they share. */
export class ToolHost<A extends object> {
  private readonly control: ApiControl<A>;
  private readonly approvals: Approvals;
  private readonly stopping = new AbortController();

  constructor(
    private readonly api: A & ApiSession,
    private readonly tools: Tools<A>,
    private readonly options: ServeMcpOptions,
    private readonly log: (text: string) => void = toStandardError,
  ) {
    this.control = controlOf<A>(api);
    const approvals = approvalsOf(this.control.prompts);
    if (!approvals) {
      throw new LempuyangError("An API served over MCP needs prompts: mcpPrompts() in createApi().");
    }
    this.approvals = approvals;
    checkNames(tools);
    // The message may hold page text, so it is for the user and not the assistant.
    approvals.onWaiting((message) => this.log(`Approval requested: ${message}`));
  }

  /** The state is here, so that this may be called more than once. */
  createServer(): McpServer {
    const server = new McpServer({ name: this.options.name, version: "0.0.0" });
    for (const [name, tool] of Object.entries(this.tools)) {
      // <dc changes-left-out/>
      if (tool.effect !== "reads" && !this.options.allowChanges) continue;
      server.registerTool(
        name,
        {
          description: tool.description,
          inputSchema: tool.input,
          annotations: { readOnlyHint: tool.effect === "reads" },
        },
        (input, context) => this.run(name, tool, input, context.mcpReq.signal),
      );
    }
    server.registerTool(
      SIGN_IN,
      { description: answers.SIGN_IN_DESCRIPTION, annotations: { readOnlyHint: false, destructiveHint: false } },
      (context) => this.signIn(context.mcpReq.signal),
    );
    return server;
  }

  /** Abandons waiting calls, stops approvals and closes the API. */
  async stop(): Promise<void> {
    this.stopping.abort();
    this.approvals.stop();
    await this.api.close();
  }

  private async run(name: string, tool: Tool<A, any>, input: unknown, request: AbortSignal): Promise<CallToolResult> {
    const changes = tool.effect !== "reads";
    return this.whileWatched(request, async (signal) => {
      const view = this.control.scoped(signal);
      let value: unknown;
      try {
        value = await tool.call(view.api, input as never);
      } catch (error) {
        const doubt = changes && view.started() ? [answers.CHANGE_MAYBE_MADE] : [];
        return this.failure(name, error, ...doubt);
      }
      return this.result(name, value, changes);
    });
  }

  private signIn(request: AbortSignal): Promise<CallToolResult> {
    return this.whileWatched(request, async (signal) => {
      try {
        await this.control.signIn(signal);
      } catch (error) {
        return this.failure(SIGN_IN, error);
      }
      return content(answers.SIGNED_IN);
    });
  }

  private failure(name: string, error: unknown, ...more: string[]): CallToolResult {
    this.note(name, error);
    const command = credentialsCommand(this.control.site, this.control.account);
    return failed(answers.failure(error, command), ...more);
  }

  // <dc answer-before-approval>
  /** Runs a tool call with a signal that also gives up on an approval, so that the assistant hears of it. */
  private async whileWatched<R>(request: AbortSignal, work: (signal: AbortSignal) => Promise<R>): Promise<R> {
    const approval = new AbortController();
    const stopListening = this.approvals.onWaiting(() => approval.abort());
    // The user may just have approved, before the browser has noticed.
    const grace = this.approvals.waiting
      ? setTimeout(() => this.approvals.waiting && approval.abort(), APPROVAL_GRACE_MS)
      : undefined;
    try {
      return await work(AbortSignal.any([request, this.stopping.signal, approval.signal]));
    } finally {
      clearTimeout(grace);
      stopListening();
    }
  }
  // </dc answer-before-approval>

  private result(name: string, value: unknown, changes: boolean): CallToolResult {
    if (value === undefined) return content(answers.DONE);
    // <dc change-made-anyway>
    const refuse = (text: string) => failed(text, ...(changes ? [answers.CHANGE_MADE] : []));
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch (error) {
      this.note(name, error);
    }
    if (json === undefined) return refuse(answers.UNREADABLE);
    const max = this.options.maxResultChars ?? 40_000;
    if (json.length > max) return refuse(answers.tooLong(json.length, max));
    // </dc change-made-anyway>
    // <dc no-structured-content/>
    return content(answers.WEBSITE_NOTE, json);
  }

  private note(name: string, error: unknown): void {
    if (error instanceof CallAbandonedError) return;
    this.log(`${name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}
