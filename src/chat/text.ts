const ESC = 0x1b;
const BEL = 0x07;
/** The 8-bit form of ESC [. */
const CSI = 0x9b;

/** Removes ANSI escape sequences (colours, cursor movement, terminal titles) from text. */
export function stripAnsi(text: string): string {
	if (!text.includes('\u001b') && !text.includes('\u009b')) return text;
	let out = '';
	let i = 0;
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code === CSI) {
			i = skipCsi(text, i + 1);
		} else if (code !== ESC) {
			out += text[i];
			i++;
		} else if (text[i + 1] === '[') {
			i = skipCsi(text, i + 2);
		} else if (text[i + 1] === ']') {
			i = skipOsc(text, i + 2);
		} else {
			// Two-character sequences such as ESC 7 or ESC ( B.
			i += text[i + 1] === '(' || text[i + 1] === ')' ? 3 : 2;
		}
	}
	return out;
}

/** Removes escape sequences and other control characters, such as the bell, from one line. */
export function printable(line: string): string {
	let out = '';
	for (const char of stripAnsi(line)) {
		const code = char.charCodeAt(0);
		if (code === 0x09 || (code >= 0x20 && code !== 0x7f)) out += char;
	}
	return out;
}

/** Skips parameter and intermediate bytes up to and including the final byte (@ to ~). */
function skipCsi(text: string, i: number): number {
	while (i < text.length) {
		const code = text.charCodeAt(i);
		i++;
		if (code >= 0x40 && code <= 0x7e) break;
	}
	return i;
}

/** Skips an operating system command, which ends with BEL or ESC \. */
function skipOsc(text: string, i: number): number {
	while (i < text.length) {
		const code = text.charCodeAt(i);
		if (code === BEL) return i + 1;
		if (code === ESC && text[i + 1] === '\\') return i + 2;
		i++;
	}
	return i;
}

/** The first non-blank line of a text, trimmed. */
export function firstLine(text: string): string {
	for (const line of text.split('\n')) {
		const trimmed = line.trim();
		if (trimmed) return trimmed;
	}
	return '';
}

const UNTITLED = 'New chat';

/** What a chat is called: its Pi session name, else its first message. */
export function chatTitle(name: string | null | undefined, firstMessage: string | null | undefined): string {
	return firstLine(name ?? '') || firstLine(firstMessage ?? '') || UNTITLED;
}

const SUMMARY_KEYS = ['path', 'file_path', 'pattern', 'query', 'url', 'command'];

/** One line about a tool call's arguments, and whether it says everything the arguments do. */
export function summarizeArguments(args: unknown): { summary: string; complete: boolean } {
	if (!args || typeof args !== 'object') return { summary: '', complete: true };
	const record = args as Record<string, unknown>;
	const keys = Object.keys(record);
	for (const key of SUMMARY_KEYS) {
		const value = record[key];
		if (typeof value !== 'string') continue;
		const summary = firstLine(value);
		return { summary, complete: keys.length === 1 && summary === value.trim() };
	}
	const json = JSON.stringify(args);
	return { summary: json === '{}' ? '' : json, complete: true };
}
