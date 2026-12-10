import {
	addPendingMessage,
	applyEvent,
	emptyTranscript,
	removePendingMessage,
	type Transcript,
	transcriptFromEntries,
} from '../chat/transcript';
import type { PiConnection } from './connection';
import type { ExitInfo } from './process';
import type { JsonAgentSessionEvent, ModelInfo } from './types';

export type ChatStatus =
	| { kind: 'starting' }
	| { kind: 'ready' }
	| { kind: 'failed'; message: string; detail?: string };

export interface ChatState {
	status: ChatStatus;
	/** Where Pi keeps the chat. Pi only writes the file once the chat has a first exchange. */
	sessionFile: string;
	sessionName: string | null;
	/** The model the chat runs, once Pi has reported it. */
	model: ModelInfo | null;
	transcript: Transcript;
}

/** Thrown when something needs Pi to be idle while it is responding. */
export class BusyError extends Error {
	constructor() {
		super('Pi is still responding. Stop it first.');
	}
}

export interface ChatRuntimeHooks {
	/** The chat started or stopped responding. */
	onRunningChange(runtime: ChatRuntime): void;
}

/**
 * One chat bound to one Pi process. Stream events are applied whether or not the chat is on screen,
 * so a chat that ran in the background shows its live transcript when the user comes back.
 */
export class ChatRuntime {
	private state: ChatState;
	private connection: PiConnection | null = null;
	private syncing: Promise<void> = Promise.resolve();
	private leafId: string | null = null;
	private listeners = new Set<(state: ChatState) => void>();

	constructor(
		sessionFile: string,
		private hooks: ChatRuntimeHooks,
	) {
		this.state = {
			status: { kind: 'starting' },
			sessionFile,
			sessionName: null,
			model: null,
			transcript: emptyTranscript,
		};
	}

	getState(): ChatState {
		return this.state;
	}

	get sessionFile(): string {
		return this.state.sessionFile;
	}

	get running(): boolean {
		return this.state.transcript.running;
	}

	/** Calls `listener` on every change. Returns a function that unsubscribes. */
	subscribe(listener: (state: ChatState) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Binds a connection that is already on this chat's session, and loads the chat from it. */
	async attach(connection: PiConnection): Promise<void> {
		this.connection = connection;
		connection.onEvent = (event) => this.onEvent(connection, event);
		connection.onExit = (info) => this.onExit(connection, info);
		this.update({ status: { kind: 'ready' } });
		await this.sync();
	}

	/** Unbinds the connection and returns it, if it is still alive. */
	detach(): PiConnection | null {
		const connection = this.connection;
		this.connection = null;
		if (!connection) return null;
		connection.onEvent = null;
		connection.onExit = null;
		return connection.alive ? connection : null;
	}

	/** Shows that the chat's process is being started again. */
	setStarting() {
		this.update({ status: { kind: 'starting' } });
	}

	/** Reports a failure to start or restart the chat's process. */
	fail(message: string, detail?: string) {
		this.update({ status: { kind: 'failed', message, detail } });
	}

	/** Sends a message. Resolves once Pi has accepted it; the answer streams in as state changes. */
	async send(text: string): Promise<void> {
		const connection = await this.requireIdle();
		connection.pristine = false;
		this.setTranscript(addPendingMessage(this.state.transcript, text));
		try {
			const { disposition } = await connection.request({ type: 'prompt', message: text });
			if (disposition === 'handled') {
				// An extension command took the message, and no run started.
				this.setTranscript(removePendingMessage(this.state.transcript));
				await this.sync();
			}
		} catch (error) {
			this.setTranscript(removePendingMessage(this.state.transcript));
			throw error;
		}
	}

	/** Stops the current answer. */
	async stop(): Promise<void> {
		await this.requireConnection().request({ type: 'abort' });
	}

	/** Switches the chat's model. */
	async setModel(provider: string, modelId: string): Promise<void> {
		const connection = this.requireConnection();
		const model = await connection.request({ type: 'set_model', provider, modelId });
		this.update({ model: { provider: model.provider, id: model.id, name: model.name } });
	}

	/**
	 * Replaces a user message and everything after it with a new message. The old branch stays in the
	 * session file, like Pi's /tree.
	 */
	async edit(entryId: string, parentId: string | null, text: string): Promise<void> {
		const connection = await this.requireIdle();
		const before = this.leafId;
		await connection.rewind(entryId);
		const { entries, leafId } = await connection.request({ type: 'get_entries' });
		if (leafId !== parentId) {
			if (leafId !== before) await this.sync();
			throw new Error('Pi could not go back to that message.');
		}
		this.leafId = leafId;
		this.setTranscript(transcriptFromEntries(entries, leafId));
		await this.send(text);
	}

	/** Reloads the chat from Pi's session. */
	sync(): Promise<void> {
		const connection = this.connection;
		if (!connection) return Promise.resolve();
		const run = (async () => {
			const [state, { entries, leafId }] = await Promise.all([
				connection.request({ type: 'get_state' }),
				connection.request({ type: 'get_entries' }),
			]);
			// An answer that started meanwhile syncs again when it settles.
			if (this.connection !== connection || this.running) return;
			this.leafId = leafId;
			this.update({
				sessionName: state.sessionName ?? null,
				model: state.model ? { provider: state.model.provider, id: state.model.id, name: state.model.name } : null,
			});
			this.setTranscript(transcriptFromEntries(entries, leafId));
		})();
		this.syncing = run.catch(() => undefined);
		return run;
	}

	private onEvent(connection: PiConnection, event: JsonAgentSessionEvent) {
		if (this.connection !== connection) return;
		if (event.type === 'session_info_changed') {
			this.update({ sessionName: event.name ?? null });
			return;
		}
		const settled = event.type === 'agent_settled';
		this.setTranscript(applyEvent(this.state.transcript, event), !settled);
		// Rebuild from the session, so user messages get their entry ids and nothing streamed is off.
		// The pool hears that the chat settled once that is done.
		if (settled) {
			void this.sync()
				.catch(() => undefined)
				.finally(() => this.hooks.onRunningChange(this));
		}
	}

	private onExit(connection: PiConnection, info: ExitInfo) {
		if (this.connection !== connection) return;
		this.connection = null;
		// When something killed Pi, what it last wrote to stderr is unrelated.
		const last = info.stderr[info.stderr.length - 1];
		const detail = info.signal
			? `It was ended with ${info.signal}.`
			: (last ?? `It exited with code ${String(info.code)}.`);
		const wasRunning = this.running;
		this.update({
			status: { kind: 'failed', message: 'Pi stopped unexpectedly.', detail },
			transcript: applyEvent(this.state.transcript, { type: 'agent_settled', aborted: true }),
		});
		if (wasRunning) this.hooks.onRunningChange(this);
	}

	private setTranscript(transcript: Transcript, report = true) {
		if (transcript === this.state.transcript) return;
		const wasRunning = this.running;
		this.update({ transcript });
		if (report && wasRunning !== this.running) this.hooks.onRunningChange(this);
	}

	private requireConnection(): PiConnection {
		if (!this.connection || this.state.status.kind !== 'ready') throw new Error('Pi is not running.');
		return this.connection;
	}

	private async requireIdle(): Promise<PiConnection> {
		this.requireConnection();
		if (this.running) throw new BusyError();
		await this.syncing;
		if (this.running) throw new BusyError();
		return this.requireConnection();
	}

	private update(change: Partial<ChatState>) {
		this.state = { ...this.state, ...change };
		for (const listener of this.listeners) listener(this.state);
	}
}
