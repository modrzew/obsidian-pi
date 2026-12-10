import { clearTimeout, setTimeout } from 'timers';
import { stripAnsi } from '../chat/text';
import {
	parseSessionsStatus,
	REWIND_COMMAND,
	SESSIONS_COMMAND,
	SESSIONS_STATUS_KEY,
	type SessionSummary,
} from './bridge';
import type { PiCommand } from './locate';
import { type ExitInfo, PiProcess } from './process';
import type { Command, JsonAgentSessionEvent, PiRecord, ResponseData, RpcExtensionUIRequest } from './types';

/** Pi gets the read-only built-in tools only. Extension tools are dropped. */
const PI_ARGS = ['--mode', 'rpc', '--tools', 'read,grep,find,ls'];
const START_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 15_000;

/** Pi could not be started. */
export class PiStartError extends Error {
	constructor(
		message: string,
		/** `pi`, or the `node` it runs on, could not be found. */
		readonly notInstalled: boolean,
		readonly detail?: string,
	) {
		super(message);
	}
}

export interface ConnectionHooks {
	/** Errors that Pi's extensions report to the user. */
	onNotice(message: string): void;
	/** Pi exited, for whatever reason. */
	onClose(connection: PiConnection): void;
}

/** One running Pi with the bridge extension loaded. Session events go to whoever is bound to it. */
export class PiConnection {
	/** Receives session events. Set by the chat bound to this connection. */
	onEvent: ((event: JsonAgentSessionEvent) => void) | null = null;
	/** Called when Pi exits without being asked to. */
	onExit: ((info: ExitInfo) => void) | null = null;
	/** Still on the empty session Pi started with. */
	pristine = true;
	private listWaiters = new Map<string, { resolve(s: SessionSummary[]): void; reject(e: Error): void }>();
	private nextListId = 0;

	private constructor(
		private process: PiProcess,
		/** The session Pi started with. */
		readonly initialSessionFile: string | null,
	) {}

	/** Starts Pi and checks that it loaded the bridge. */
	static async start(
		command: PiCommand,
		bridgePath: string,
		cwd: string,
		hooks: ConnectionHooks,
		/** Model pattern for `--model`, e.g. the plugin's default-model setting. */
		model?: string,
	): Promise<PiConnection> {
		let connection: PiConnection | null = null;
		let exit: ExitInfo | null = null;
		const pi = new PiProcess(command, [...PI_ARGS, ...(model ? ['--model', model] : []), '-e', bridgePath], cwd, {
			onRecord: (record) => connection?.onRecord(record, hooks),
			onExit: (info) => {
				exit = info;
				if (!connection) return;
				connection.onProcessExit(info);
				hooks.onClose(connection);
			},
		});
		try {
			const state = await pi.request({ type: 'get_state' }, START_TIMEOUT_MS);
			const { commands } = await pi.request({ type: 'get_commands' }, START_TIMEOUT_MS);
			// Without the bridge, its commands would reach the model as messages.
			const names = new Set(commands.map((c) => c.name));
			if (!names.has(SESSIONS_COMMAND) || !names.has(REWIND_COMMAND)) {
				throw new Error('Pi did not load the extension this plugin needs.');
			}
			connection = new PiConnection(pi, state.sessionFile ?? null);
			return connection;
		} catch (error) {
			const info = exit as ExitInfo | null;
			if (info?.notFound) throw new PiStartError("Pi isn't installed.", true);
			const detail = pi.lastStderrLine();
			await pi.stop();
			if (info) throw new PiStartError('Pi stopped while starting.', false, detail);
			throw new PiStartError(error instanceof Error ? error.message : String(error), false, detail);
		}
	}

	get alive(): boolean {
		return !this.process.exited;
	}

	request<C extends Command>(command: C, timeoutMs?: number): Promise<ResponseData<C['type']>> {
		return this.process.request(command, timeoutMs);
	}

	/** Pi's chats in the vault, from Pi's own session manager. Works while Pi is responding. */
	async listSessions(): Promise<SessionSummary[]> {
		const requestId = String(++this.nextListId);
		const result = new Promise<SessionSummary[]>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.listWaiters.delete(requestId);
				reject(new Error('Pi did not list the chats in time.'));
			}, LIST_TIMEOUT_MS);
			this.listWaiters.set(requestId, {
				resolve: (sessions) => {
					clearTimeout(timer);
					resolve(sessions);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
		});
		try {
			await this.request({ type: 'prompt', message: `/${SESSIONS_COMMAND} ${requestId}` });
		} catch (error) {
			this.settleList(requestId, error instanceof Error ? error : new Error(String(error)));
		}
		return result;
	}

	/** Moves the session back to just before a user message. The caller checks where it ended up. */
	async rewind(entryId: string): Promise<void> {
		await this.request({ type: 'prompt', message: `/${REWIND_COMMAND} ${entryId}` });
	}

	lastStderrLine(): string | undefined {
		return this.process.lastStderrLine();
	}

	/** Ends Pi: closes stdin, then kills it if it hasn't exited after a few seconds. */
	stop(): Promise<void> {
		this.onEvent = null;
		this.onExit = null;
		return this.process.stop();
	}

	private onRecord(record: PiRecord, hooks: ConnectionHooks) {
		switch (record.type) {
			case 'response':
				return;
			case 'extension_ui_request':
				this.onExtensionUi(record, hooks);
				return;
			case 'extension_error':
				console.warn(`Pi extension error (${record.event}): ${record.error}`);
				return;
			default:
				this.onEvent?.(record);
		}
	}

	private onExtensionUi(request: RpcExtensionUIRequest, hooks: ConnectionHooks) {
		switch (request.method) {
			case 'select':
			case 'confirm':
			case 'input':
			case 'editor':
				// There is no UI for extension dialogs here. Unanswered, they would block the extension.
				this.process.write({ type: 'extension_ui_response', id: request.id, cancelled: true });
				return;
			case 'notify':
				if (request.notifyType === 'error') hooks.onNotice(stripAnsi(request.message));
				return;
			case 'setStatus': {
				if (request.statusKey !== SESSIONS_STATUS_KEY) return;
				const status = parseSessionsStatus(request.statusText);
				if (!status) return;
				this.settleList(
					status.requestId,
					status.error !== undefined ? new Error(status.error) : (status.sessions ?? []),
				);
				return;
			}
		}
	}

	private settleList(requestId: string, result: SessionSummary[] | Error) {
		const waiter = this.listWaiters.get(requestId);
		if (!waiter) return;
		this.listWaiters.delete(requestId);
		if (result instanceof Error) waiter.reject(result);
		else waiter.resolve(result);
	}

	private onProcessExit(info: ExitInfo) {
		for (const id of [...this.listWaiters.keys()]) this.settleList(id, new Error('Pi stopped.'));
		if (!info.expected) this.onExit?.(info);
	}
}
