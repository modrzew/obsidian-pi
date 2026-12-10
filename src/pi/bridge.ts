import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

// A small Pi extension passed with `-e`. It adds what RPC mode lacks: listing sessions with Pi's own
// SessionManager, and moving back in the session tree to edit a message in place. It also tells the
// model it runs in a vault, and blocks write tools behind `--tools`.

export const SESSIONS_COMMAND = 'obsidian-pi-sessions';
export const REWIND_COMMAND = 'obsidian-pi-rewind';
/** Commands can't return data over RPC, so the session list comes back as this status update. */
export const SESSIONS_STATUS_KEY = 'obsidian-pi:sessions';

const BRIDGE_SOURCE = `// Written by the Pi Chat plugin for Obsidian, and removed when it stops.
import { SessionManager } from "@earendil-works/pi-coding-agent";

const SESSIONS_KEY = ${JSON.stringify(SESSIONS_STATUS_KEY)};
const WRITE_TOOLS = new Set(["bash", "powershell", "edit", "write"]);

export default function (pi) {
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.obsidian = [
      "You are running inside Obsidian, in the user's vault, which is your working directory. The user is chatting with you about their notes, which are Markdown files.",
      "You have read-only access. You cannot create, change or delete files, or run commands. If the user asks for a change, give them the text to paste instead.",
      "When you mention a note, link it as an Obsidian wikilink, e.g. [[Note name]] or [[Folder/Note name#Heading]], so the user can open it.",
    ].join("\\n");
  });

  pi.on("tool_call", (event) => {
    if (WRITE_TOOLS.has(event.toolName)) return { block: true, reason: "The vault is read-only in Obsidian." };
  });

  pi.registerCommand(${JSON.stringify(SESSIONS_COMMAND)}, {
    description: "Lists this folder's sessions (used by the Obsidian plugin)",
    handler: async (args, ctx) => {
      const requestId = args.trim();
      try {
        const sessions = await SessionManager.list(ctx.cwd, ctx.sessionManager.getSessionDir());
        ctx.ui.setStatus(SESSIONS_KEY, JSON.stringify({
          requestId,
          sessions: sessions.map((s) => ({
            path: s.path,
            id: s.id,
            name: s.name,
            firstMessage: s.firstMessage.slice(0, 200),
            created: s.created.getTime(),
            modified: s.modified.getTime(),
            messageCount: s.messageCount,
          })),
        }));
      } catch (error) {
        ctx.ui.setStatus(SESSIONS_KEY, JSON.stringify({ requestId, error: String(error) }));
      }
    },
  });

  pi.registerCommand(${JSON.stringify(REWIND_COMMAND)}, {
    description: "Moves the session back to just before a user message (used by the Obsidian plugin)",
    handler: async (args, ctx) => {
      await ctx.waitForIdle();
      await ctx.navigateTree(args.trim(), { summarize: false });
    },
  });
}
`;

/** The bridge extension, written to a private temporary folder because Pi executes it. */
export interface BridgeFile {
	path: string;
	remove(): Promise<void>;
}

export async function writeBridge(): Promise<BridgeFile> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-chat-'));
	const file = path.join(dir, 'obsidian-bridge.js');
	await fs.writeFile(file, BRIDGE_SOURCE, { encoding: 'utf8', mode: 0o600 });
	return {
		path: file,
		remove: () => fs.rm(dir, { recursive: true, force: true }),
	};
}

/** A chat as Pi's session list describes it. */
export interface SessionSummary {
	path: string;
	id: string;
	name?: string;
	firstMessage: string;
	created: number;
	modified: number;
	messageCount: number;
}

export interface SessionsStatus {
	requestId: string;
	sessions?: SessionSummary[];
	error?: string;
}

/** Reads the bridge's session list status. Returns null for anything else. */
export function parseSessionsStatus(text: string | undefined): SessionsStatus | null {
	if (!text) return null;
	try {
		const value = JSON.parse(text) as unknown;
		if (!value || typeof value !== 'object') return null;
		const status = value as Partial<SessionsStatus>;
		if (typeof status.requestId !== 'string') return null;
		return {
			requestId: status.requestId,
			sessions: Array.isArray(status.sessions) ? status.sessions : undefined,
			error: typeof status.error === 'string' ? status.error : undefined,
		};
	} catch {
		return null;
	}
}
