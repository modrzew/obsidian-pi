import { type ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { clearTimeout, setTimeout } from 'timers';
import { printable } from '../chat/text';
import { JsonlDecoder } from './jsonl';
import type { PiCommand } from './locate';
import type { Command, PiRecord, ResponseData } from './types';

/** How a Pi process ended. */
export interface ExitInfo {
	code: number | null;
	signal: NodeJS.Signals | null;
	/** The executable or a program it needs (`node`) could not be found. */
	notFound: boolean;
	/** True when {@link PiProcess.stop} ended it. */
	expected: boolean;
	/** The last lines Pi wrote to stderr. */
	stderr: string[];
}

export interface PiProcessHandlers {
	onRecord(record: PiRecord): void;
	onExit(info: ExitInfo): void;
}

const STDERR_LINES = 20;
const STOP_GRACE_MS = 2000;
const KILL_GRACE_MS = 1000;
/** Exit code of a shell, or of `env` in a shebang, when a program isn't found. */
const NOT_FOUND_EXIT_CODES = [127, 9009];

/** Pi running in RPC mode: JSONL over stdin and stdout, with responses matched to commands by id. */
export class PiProcess {
	private child: ChildProcessWithoutNullStreams;
	private decoder = new JsonlDecoder();
	private pending = new Map<string, { resolve(data: unknown): void; reject(error: Error): void }>();
	private nextId = 0;
	private stderr: string[] = [];
	private stderrRest = '';
	private exitInfo: ExitInfo | null = null;
	private stopping = false;
	private exitWaiters: (() => void)[] = [];

	constructor(
		command: PiCommand,
		args: string[],
		cwd: string,
		private handlers: PiProcessHandlers,
	) {
		const quote = (arg: string) => (command.shell ? `"${arg}"` : arg);
		this.child = spawn(quote(command.file), command.shell ? args.map(quote) : args, {
			cwd,
			env: command.env,
			shell: command.shell,
			stdio: ['pipe', 'pipe', 'pipe'],
			windowsHide: true,
		});
		this.child.stdout.on('data', (chunk: Buffer) => this.onLines(this.decoder.push(chunk)));
		this.child.stdout.on('end', () => this.onLines(this.decoder.end()));
		this.child.stderr.setEncoding('utf8');
		this.child.stderr.on('data', (chunk: string) => this.onStderr(chunk));
		// Writes after Pi has gone fail with EPIPE; the exit handler reports that.
		this.child.stdin.on('error', () => undefined);
		this.child.on('error', (error: NodeJS.ErrnoException) => {
			// Only a failed spawn has no pid; other errors are followed by `close`.
			if (this.child.pid === undefined) this.finish(null, null, error.code === 'ENOENT');
		});
		this.child.on('close', (code, signal) => this.finish(code, signal, false));
	}

	get exited(): boolean {
		return this.exitInfo !== null;
	}

	lastStderrLine(): string | undefined {
		return this.stderr[this.stderr.length - 1];
	}

	/** Sends a command and resolves with its response data. Rejects when Pi reports a failure or exits. */
	request<C extends Command>(command: C, timeoutMs?: number): Promise<ResponseData<C['type']>> {
		if (this.exitInfo) return Promise.reject(new Error('Pi is not running.'));
		const id = `obsidian-${++this.nextId}`;
		return new Promise((resolve, reject) => {
			const timer =
				timeoutMs === undefined
					? undefined
					: setTimeout(() => {
							this.pending.delete(id);
							reject(new Error(`Pi did not answer ${command.type} in time.`));
						}, timeoutMs);
			this.pending.set(id, {
				resolve: (data) => {
					clearTimeout(timer);
					resolve(data as ResponseData<C['type']>);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			});
			this.write({ ...command, id });
		});
	}

	/** Writes one record to Pi's stdin. */
	write(record: object) {
		if (this.exitInfo || this.stopping) return;
		this.child.stdin.write(`${JSON.stringify(record)}\n`);
	}

	/** Ends stdin so Pi shuts down by itself, and kills it if it doesn't within a few seconds. */
	async stop(): Promise<void> {
		if (this.exitInfo) return;
		this.stopping = true;
		this.child.stdin.end();
		if (await this.waitForExit(STOP_GRACE_MS)) return;
		this.child.kill('SIGTERM');
		if (await this.waitForExit(KILL_GRACE_MS)) return;
		this.child.kill('SIGKILL');
		await this.waitForExit(KILL_GRACE_MS);
	}

	private waitForExit(timeoutMs: number): Promise<boolean> {
		if (this.exitInfo) return Promise.resolve(true);
		return new Promise((resolve) => {
			const timer = setTimeout(() => resolve(false), timeoutMs);
			this.exitWaiters.push(() => {
				clearTimeout(timer);
				resolve(true);
			});
		});
	}

	private onLines(lines: string[]) {
		for (const line of lines) {
			let record: PiRecord;
			try {
				record = JSON.parse(line) as PiRecord;
			} catch {
				continue;
			}
			if (record.type === 'response' && record.id !== undefined) {
				const pending = this.pending.get(record.id);
				if (!pending) continue;
				this.pending.delete(record.id);
				if (record.success) pending.resolve('data' in record ? record.data : undefined);
				else pending.reject(new Error(record.error));
				continue;
			}
			this.handlers.onRecord(record);
		}
	}

	private onStderr(chunk: string) {
		const lines = (this.stderrRest + chunk).split('\n');
		this.stderrRest = lines.pop() ?? '';
		for (const line of lines) this.addStderrLine(line);
	}

	private addStderrLine(line: string) {
		const clean = printable(line).trim();
		if (!clean) return;
		this.stderr.push(clean);
		if (this.stderr.length > STDERR_LINES) this.stderr.shift();
	}

	private finish(code: number | null, signal: NodeJS.Signals | null, spawnNotFound: boolean) {
		if (this.exitInfo) return;
		this.addStderrLine(this.stderrRest);
		this.stderrRest = '';
		this.exitInfo = {
			code,
			signal,
			notFound: spawnNotFound || (code !== null && NOT_FOUND_EXIT_CODES.includes(code)),
			expected: this.stopping,
			stderr: this.stderr,
		};
		const error = new Error('Pi stopped.');
		for (const pending of this.pending.values()) pending.reject(error);
		this.pending.clear();
		for (const waiter of this.exitWaiters) waiter();
		this.exitWaiters = [];
		this.handlers.onExit(this.exitInfo);
	}
}
