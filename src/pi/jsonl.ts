import { StringDecoder } from 'string_decoder';

/**
 * Splits Pi's stdout into JSONL records. Splits on LF only: U+2028 and U+2029 are valid inside JSON
 * strings, which rules out `readline`. Multi-byte characters split across chunks are kept whole.
 */
export class JsonlDecoder {
	private decoder = new StringDecoder('utf8');
	private buffer = '';

	/** Adds a chunk and returns the lines it completed, without line endings or blank lines. */
	push(chunk: Buffer | string): string[] {
		this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
		const lines: string[] = [];
		let start = 0;
		let end: number;
		while ((end = this.buffer.indexOf('\n', start)) >= 0) {
			addLine(lines, this.buffer.slice(start, end));
			start = end + 1;
		}
		this.buffer = this.buffer.slice(start);
		return lines;
	}

	/** Returns what is left once the stream has ended. */
	end(): string[] {
		const rest = this.buffer + this.decoder.end();
		this.buffer = '';
		const lines: string[] = [];
		addLine(lines, rest);
		return lines;
	}
}

function addLine(lines: string[], line: string) {
	const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
	if (trimmed.trim()) lines.push(trimmed);
}
