import { describe, expect, test } from 'bun:test';
import { JsonlDecoder } from './jsonl';

describe('JsonlDecoder', () => {
	test('splits records on LF and keeps partial lines for the next chunk', () => {
		const decoder = new JsonlDecoder();
		expect(decoder.push(Buffer.from('{"a":1}\n{"b"'))).toEqual(['{"a":1}']);
		expect(decoder.push(Buffer.from(':2}\n\n{"c":3}'))).toEqual(['{"b":2}']);
		expect(decoder.end()).toEqual(['{"c":3}']);
	});

	test('strips a CR before the LF', () => {
		const decoder = new JsonlDecoder();
		expect(decoder.push(Buffer.from('{"a":1}\r\n'))).toEqual(['{"a":1}']);
	});

	test('keeps multi-byte characters split across chunks', () => {
		const bytes = Buffer.from('{"t":"zażółć 🍅"}\n');
		const decoder = new JsonlDecoder();
		const lines: string[] = [];
		for (let i = 0; i < bytes.length; i++) lines.push(...decoder.push(bytes.subarray(i, i + 1)));
		expect(lines).toEqual(['{"t":"zażółć 🍅"}']);
		expect((JSON.parse(lines[0] ?? '') as { t: string }).t).toBe('zażółć 🍅');
	});

	test('does not split on U+2028 or U+2029 inside a string', () => {
		const record = JSON.stringify({ text: 'one two three' });
		const decoder = new JsonlDecoder();
		const lines = decoder.push(Buffer.from(`${record}\n`));
		expect(lines).toEqual([record]);
		expect((JSON.parse(lines[0] ?? '') as { text: string }).text).toBe('one two three');
	});
});
