import { spawn } from 'child_process';
import { constants, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearTimeout, setTimeout } from 'timers';

/** How to run the user's `pi`. */
export interface PiCommand {
	/** Absolute path of the executable. */
	file: string;
	/** The environment to run it in, with a PATH on which `node` resolves too. */
	env: NodeJS.ProcessEnv;
	/** Windows `.cmd` shims only run through a shell. */
	shell: boolean;
}

const SHELL_TIMEOUT_MS = 5000;
const START = '__pi_chat_path_start__';
const END = '__pi_chat_path_end__';
const isWindows = process.platform === 'win32';

let shellPath: Promise<string | null> | null = null;

/**
 * Finds `pi` on the user's PATH. Returns null when it isn't installed.
 * `refresh` asks the login shell for its PATH again, e.g. after the user installed Pi.
 */
export async function locatePi(refresh = false): Promise<PiCommand | null> {
	if (refresh || !shellPath) shellPath = loginShellPath();
	const searchPath = joinPaths([await shellPath, getPath(process.env), ...extraDirs()]);
	const file = await findExecutable('pi', searchPath);
	if (!file) return null;
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
	env.PATH = searchPath;
	return { file, env, shell: isWindows && /\.(cmd|bat)$/i.test(file) };
}

/**
 * GUI apps on macOS don't inherit the PATH set in shell profiles, so ask the login shell for it.
 * Profiles can print other output, so the PATH is read from between markers.
 */
function loginShellPath(): Promise<string | null> {
	if (isWindows) return Promise.resolve(null);
	const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
	return new Promise((resolve) => {
		let output = '';
		// The braces around ${PATH} matter: a bare $PATH would swallow the underscore marker into the variable name.
		const child = spawn(shell, ['-ilc', `printf '%s' "${START}\${PATH}${END}"`], {
			stdio: ['ignore', 'pipe', 'ignore'],
		});
		const timer = setTimeout(() => child.kill('SIGKILL'), SHELL_TIMEOUT_MS);
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => (output += chunk));
		child.on('error', () => {
			clearTimeout(timer);
			resolve(null);
		});
		child.on('close', () => {
			clearTimeout(timer);
			const start = output.indexOf(START);
			const end = output.indexOf(END, start);
			resolve(start >= 0 && end > start ? output.slice(start + START.length, end) : null);
		});
	});
}

/** Where installers usually put `pi` and `node`, in case neither PATH has them. */
function extraDirs(): string[] {
	if (isWindows) return [];
	const home = os.homedir();
	return [
		'/usr/local/bin',
		'/opt/homebrew/bin',
		path.join(home, '.local', 'bin'),
		path.join(home, '.bun', 'bin'),
		path.join(home, '.npm-global', 'bin'),
	];
}

function getPath(env: NodeJS.ProcessEnv): string | null {
	const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
	return key ? (env[key] ?? null) : null;
}

/** Joins PATH lists and single directories, keeping the first of any duplicates. */
function joinPaths(parts: (string | null)[]): string {
	const dirs: string[] = [];
	for (const part of parts) {
		if (!part) continue;
		for (const dir of part.split(path.delimiter)) {
			if (dir && !dirs.includes(dir)) dirs.push(dir);
		}
	}
	return dirs.join(path.delimiter);
}

async function findExecutable(name: string, searchPath: string): Promise<string | null> {
	const names = isWindows ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`] : [name];
	for (const dir of searchPath.split(path.delimiter)) {
		for (const candidate of names) {
			const file = path.join(dir, candidate);
			try {
				const stat = await fs.stat(file);
				if (!stat.isFile()) continue;
				if (!isWindows) await fs.access(file, constants.X_OK);
				return file;
			} catch {
				// Not here.
			}
		}
	}
	return null;
}
