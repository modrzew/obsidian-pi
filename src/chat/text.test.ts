import { describe, expect, test } from 'bun:test';
import { chatTitle, printable, stripAnsi, summarizeArguments } from './text';

describe('stripAnsi', () => {
	test('removes colours as Pi extensions write them', () => {
		const text = '\u001b[38;5;140mThinking:\u001b[39m \u001b[38;5;109mLet me grep.\u001b[39m';
		expect(stripAnsi(text)).toBe('Thinking: Let me grep.');
	});

	test('removes terminal titles and leaves other text alone', () => {
		expect(stripAnsi('\u001b]0;title\u0007done ✓')).toBe('done ✓');
		expect(stripAnsi('plain [text]')).toBe('plain [text]');
	});
});

describe('printable', () => {
	test('drops bells and other control characters', () => {
		expect(printable('\u0007\u0007\u001b[31mError:\u001b[0m\tbad\r')).toBe('Error:\tbad');
	});
});

describe('chatTitle', () => {
	test('prefers the session name, then the first line of the first message', () => {
		expect(chatTitle('Garden plan', 'Which notes?')).toBe('Garden plan');
		expect(chatTitle(undefined, '\n  Which notes mention tomatoes?\nMore')).toBe(
			'Which notes mention tomatoes?',
		);
		expect(chatTitle('  ', '')).toBe('New chat');
	});
});

describe('summarizeArguments', () => {
	test('uses the first known argument', () => {
		expect(summarizeArguments({ pattern: 'tomato', ignoreCase: true })).toEqual({
			summary: 'tomato',
			complete: false,
		});
		expect(summarizeArguments({ path: 'Seeds.md' })).toEqual({ summary: 'Seeds.md', complete: true });
	});

	test('falls back to compact JSON', () => {
		expect(summarizeArguments({ limit: 3 })).toEqual({ summary: '{"limit":3}', complete: true });
		expect(summarizeArguments({})).toEqual({ summary: '', complete: true });
	});
});
