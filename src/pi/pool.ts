import { chatTitle } from '../chat/text';
import { firstUserText } from '../chat/transcript';
import { type BridgeFile, type SessionSummary, writeBridge } from './bridge';
import { ChatRuntime } from './chat-runtime';
import { PiConnection, PiStartError } from './connection';
import { locatePi, type PiCommand } from './locate';
import type { ModelInfo } from './types';

/** Whether Pi can be started at all. Chats have their own status. */
export type PoolStatus =
	| { kind: 'idle' }
	| { kind: 'starting' }
	| { kind: 'ready' }
	| { kind: 'not-installed' }
	| { kind: 'failed'; message: string; detail?: string };

/** A chat that is responding, which the list shows even before Pi has saved it. */
export interface RunningChat {
	sessionFile: string;
	title: string;
}

/**
 * The Pi processes of the vault. One process per chat that is responding or on screen, plus at most
 * one spare, which lists the chats and becomes the next chat opened.
 */
export class PiPool {
	private status: PoolStatus = { kind: 'idle' };
	private command: Promise<PiCommand | null> | null = null;
	private bridge: Promise<BridgeFile> | null = null;
	/** The idle process that lists chats and becomes the next chat opened. */
	private spare: PiConnection | null = null;
	/** A spare being started, e.g. to list chats when no process is up. */
	private spareStarting: Promise<PiConnection> | null = null;
	/** Every live process, bound or spare. */
	private connections = new Set<PiConnection>();
	/** Bound chats by session file. A session is never bound to two processes. */
	private runtimes = new Map<string, ChatRuntime>();
	private binding = new Map<ChatRuntime, Promise<void>>();
	/** How many views show each chat. */
	private shown = new Map<ChatRuntime, number>();
	private listeners = new Set<() => void>();
	private noticeListeners = new Set<(message: string) => void>();
	private attempts = 0;
	private disposed = false;
	/** The models Pi can run, cached once listed. */
	private models: ModelInfo[] | null = null;

	constructor(
		private cwd: string,
		private locate: (refresh: boolean) => Promise<PiCommand | null> = locatePi,
		/** Model pattern passed to `--model` for new processes. Empty follows Pi's own configuration. */
		private defaultModel: () => string = () => '',
	) {}

	getStatus(): PoolStatus {
		return this.status;
	}

	/** Calls `listener` when the status or the set of running chats changes. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Errors that Pi's extensions report to the user. */
	onNotice(listener: (message: string) => void): () => void {
		this.noticeListeners.add(listener);
		return () => this.noticeListeners.delete(listener);
	}

	/** Makes sure a process is up, e.g. to list chats. Also retries after Pi wasn't found. */
	async start(): Promise<void> {
		await this.anyConnection().catch(() => undefined);
	}

	/** Pi's chats in the vault, newest first. Chats that are responding but not saved yet aren't included. */
	async listSessions(): Promise<SessionSummary[]> {
		const sessions = await (await this.anyConnection()).listSessions();
		return [...sessions].sort((a, b) => b.modified - a.modified);
	}

	/** The models Pi can run, from its configuration. */
	async listModels(): Promise<ModelInfo[]> {
		if (this.models) return this.models;
		const { models } = await (await this.anyConnection()).request({ type: 'get_available_models' });
		this.models = models.map((model) => ({ provider: model.provider, id: model.id, name: model.name }));
		return this.models;
	}

	/** Chats that are responding, in the background or on screen. */
	runningChats(): RunningChat[] {
		return [...this.runtimes.values()]
			.filter((runtime) => runtime.running)
			.map((runtime) => {
				const state = runtime.getState();
				return {
					sessionFile: state.sessionFile,
					title: chatTitle(state.sessionName, firstUserText(state.transcript)),
				};
			});
	}

	/** Number of live Pi processes. */
	get processCount(): number {
		return this.connections.size;
	}

	/**
	 * Opens a chat and counts it as shown until {@link hide} is called. A chat that is already bound,
	 * e.g. one responding in the background, is reused as it is.
	 */
	async openChat(sessionFile: string): Promise<ChatRuntime> {
		let runtime = this.runtimes.get(sessionFile);
		if (!runtime) {
			const created = this.createRuntime(sessionFile);
			runtime = created;
			this.binding.set(
				created,
				this.bind(created, async (connection) => {
					const { cancelled } = await connection.request({ type: 'switch_session', sessionPath: sessionFile });
					if (cancelled) throw new Error('A Pi extension cancelled opening this chat.');
				}),
			);
		}
		return this.showWhenBound(runtime);
	}

	/** Starts a chat and counts it as shown until {@link hide} is called. */
	async newChat(): Promise<ChatRuntime> {
		const connection = await this.acquire();
		let sessionFile = connection.pristine ? connection.initialSessionFile : null;
		try {
			if (!sessionFile) {
				const { cancelled } = await connection.request({ type: 'new_session' });
				if (cancelled) throw new Error('A Pi extension cancelled starting a chat.');
				sessionFile = (await connection.request({ type: 'get_state' })).sessionFile ?? null;
			}
			if (!sessionFile || this.runtimes.has(sessionFile)) throw new Error('Pi did not start a new chat.');
		} catch (error) {
			this.offerSpare(connection);
			throw error;
		}
		const runtime = this.createRuntime(sessionFile);
		this.binding.set(runtime, this.attach(runtime, connection));
		return this.showWhenBound(runtime);
	}

	/** The view stopped showing a chat. Unless it is responding, its process becomes the spare. */
	hide(runtime: ChatRuntime) {
		const count = (this.shown.get(runtime) ?? 0) - 1;
		if (count > 0) this.shown.set(runtime, count);
		else this.shown.delete(runtime);
		this.release(runtime);
	}

	/** Starts a chat's process again after it stopped. */
	async restart(runtime: ChatRuntime): Promise<void> {
		const dead = runtime.detach();
		if (dead) void dead.stop();
		runtime.setStarting();
		const sessionPath = runtime.sessionFile;
		const binding = this.bind(runtime, async (connection) => {
			await connection.request({ type: 'switch_session', sessionPath });
		});
		this.binding.set(runtime, binding);
		await binding.catch(() => undefined);
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		this.listeners.clear();
		this.noticeListeners.clear();
		this.spare = null;
		await this.spareStarting?.catch(() => undefined);
		for (const runtime of this.runtimes.values()) runtime.detach();
		this.runtimes.clear();
		await Promise.all([...this.connections].map((connection) => connection.stop()));
		this.connections.clear();
		const bridge = await this.bridge?.catch(() => null);
		await bridge?.remove().catch(() => undefined);
		this.bridge = null;
	}

	private createRuntime(sessionFile: string): ChatRuntime {
		const runtime = new ChatRuntime(sessionFile, {
			onRunningChange: (changed) => {
				this.emit();
				this.release(changed);
			},
		});
		this.runtimes.set(sessionFile, runtime);
		return runtime;
	}

	private async showWhenBound(runtime: ChatRuntime): Promise<ChatRuntime> {
		this.shown.set(runtime, (this.shown.get(runtime) ?? 0) + 1);
		try {
			await this.binding.get(runtime);
		} catch (error) {
			this.hide(runtime);
			throw error;
		}
		return runtime;
	}

	/** Gets a process for a chat, moves it to the chat's session and binds it. */
	private async bind(runtime: ChatRuntime, prepare: (connection: PiConnection) => Promise<void>) {
		let connection: PiConnection;
		try {
			connection = await this.acquire();
		} catch (error) {
			const detail = error instanceof PiStartError ? error.detail : undefined;
			runtime.fail(error instanceof Error ? error.message : String(error), detail);
			throw error;
		}
		try {
			await prepare(connection);
			connection.pristine = false;
		} catch (error) {
			this.offerSpare(connection);
			runtime.fail(error instanceof Error ? error.message : String(error));
			throw error;
		}
		await this.attach(runtime, connection);
	}

	private async attach(runtime: ChatRuntime, connection: PiConnection) {
		await runtime.attach(connection);
		// The view may have let go of the chat while its process was starting.
		if (this.runtimes.get(runtime.sessionFile) !== runtime) {
			const unused = runtime.detach();
			if (unused) this.offerSpare(unused);
		}
	}

	/** Unbinds a chat that is neither shown nor responding. Its process becomes the spare or stops. */
	private release(runtime: ChatRuntime) {
		if (this.shown.has(runtime) || runtime.running) return;
		if (this.runtimes.get(runtime.sessionFile) !== runtime) return;
		this.runtimes.delete(runtime.sessionFile);
		this.binding.delete(runtime);
		const connection = runtime.detach();
		if (connection) this.offerSpare(connection);
		this.emit();
	}

	/** Keeps a process that is no longer needed as the spare, or stops it if there is one. */
	private offerSpare(connection: PiConnection) {
		if (!connection.alive) return;
		if (this.spare || this.spareStarting || this.disposed) void connection.stop();
		else this.spare = connection;
	}

	/** Takes the spare, or starts a process when there is none. */
	private acquire(): Promise<PiConnection> {
		const spare = this.spare;
		this.spare = null;
		if (spare?.alive) return Promise.resolve(spare);
		const starting = this.spareStarting;
		this.spareStarting = null;
		return starting ? starting.catch(() => this.spawn()) : this.spawn();
	}

	/** Any live process will do to list chats, even one that is responding. */
	private anyConnection(): Promise<PiConnection> {
		for (const connection of this.connections) {
			if (!connection.alive) continue;
			// Pi runs, whatever went wrong before.
			if (this.status.kind !== 'ready') this.setStatus({ kind: 'ready' });
			return Promise.resolve(connection);
		}
		if (!this.spareStarting) {
			const starting = this.spawn();
			this.spareStarting = starting;
			starting.then(
				(connection) => {
					if (this.spareStarting !== starting) return;
					this.spareStarting = null;
					this.offerSpare(connection);
				},
				() => {
					if (this.spareStarting === starting) this.spareStarting = null;
				},
			);
		}
		return this.spareStarting;
	}

	private async spawn(): Promise<PiConnection> {
		if (this.status.kind !== 'ready') this.setStatus({ kind: 'starting' });
		try {
			this.command ??= this.locate(this.attempts++ > 0);
			const command = await this.command;
			if (!command) throw new PiStartError("Pi isn't installed.", true);
			this.bridge ??= writeBridge();
			const bridge = await this.bridge;
			const connection = await PiConnection.start(
				command,
				bridge.path,
				this.cwd,
				{
					onNotice: (message) => {
						for (const listener of this.noticeListeners) listener(message);
					},
					onClose: (closed) => this.onClose(closed),
				},
				this.defaultModel(),
			);
			if (this.disposed) {
				await connection.stop();
				throw new Error('Pi Chat was turned off.');
			}
			this.connections.add(connection);
			this.setStatus({ kind: 'ready' });
			return connection;
		} catch (error) {
			if (error instanceof PiStartError && error.notInstalled) {
				// Look again next time, e.g. after the user installed Pi.
				this.command = null;
				this.setStatus({ kind: 'not-installed' });
			} else if (!this.disposed) {
				this.setStatus({
					kind: 'failed',
					message: error instanceof Error ? error.message : String(error),
					detail: error instanceof PiStartError ? error.detail : undefined,
				});
			}
			throw error;
		}
	}

	private onClose(connection: PiConnection) {
		this.connections.delete(connection);
		if (this.spare === connection) this.spare = null;
		this.emit();
	}

	private setStatus(status: PoolStatus) {
		this.status = status;
		this.emit();
	}

	private emit() {
		for (const listener of this.listeners) listener();
	}
}
