import { describe, expect, test } from 'bun:test';
import type { JsonAgentSessionEvent, SessionEntry } from '../pi/types';
import {
	activeBranch,
	addPendingMessage,
	applyEvent,
	assistantText,
	emptyTranscript,
	type Transcript,
	transcriptFromEntries,
} from './transcript';

const usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function entry(id: string, parentId: string | null, fields: object): SessionEntry {
	return { id, parentId, timestamp: '2026-12-09T00:00:00.000Z', ...fields } as SessionEntry;
}

function user(id: string, parentId: string | null, text: string, timestamp: number) {
	return entry(id, parentId, {
		type: 'message',
		message: { role: 'user', content: [{ type: 'text', text }], timestamp },
	});
}

function assistantMessage(content: object[], timestamp: number, extra: object = {}) {
	return {
		role: 'assistant',
		content,
		api: 'test',
		provider: 'test',
		model: 'test',
		usage,
		stopReason: 'stop',
		timestamp,
		...extra,
	};
}

function apply(transcript: Transcript, events: object[]): Transcript {
	return events.reduce<Transcript>(
		(state, event) => applyEvent(state, event as JsonAgentSessionEvent),
		transcript,
	);
}

describe('transcriptFromEntries', () => {
	const entries: SessionEntry[] = [
		entry('s1', null, { type: 'message', message: { role: 'system', content: '', timestamp: 1 } }),
		user('u1', 's1', 'Which notes mention tomatoes?', 2),
		entry('a1', 'u1', {
			type: 'message',
			message: assistantMessage(
				[
					{ type: 'thinking', thinking: 'Let me grep.' },
					{ type: 'toolCall', id: 'call1', name: 'grep', arguments: { pattern: 'tomato' } },
				],
				3,
			),
		}),
		entry('t1', 'a1', {
			type: 'message',
			message: {
				role: 'toolResult',
				toolCallId: 'call1',
				toolName: 'grep',
				content: [{ type: 'text', text: 'Seeds.md:3: - tomato' }],
				isError: false,
				timestamp: 4,
			},
		}),
		entry('m1', 't1', { type: 'model_change', provider: 'x', modelId: 'y' }),
		entry('a2', 'm1', {
			type: 'message',
			message: assistantMessage([{ type: 'text', text: '[[Seeds]] does.' }], 5),
		}),
		entry('c1', 'a2', { type: 'compaction', summary: 'Earlier talk', firstKeptEntryId: 'a2', tokensBefore: 9 }),
		entry('x1', 'c1', { type: 'custom_message', customType: 'ext', content: 'Shown', display: true }),
		entry('x2', 'x1', { type: 'custom_message', customType: 'ext', content: 'Hidden', display: false }),
		entry('z1', 'x2', { type: 'something_new', whatever: true }),
		// An abandoned branch from an edit.
		user('u2', 's1', 'Old question', 6),
	];

	test('follows the active branch from the leaf to the root', () => {
		expect(activeBranch(entries, 'z1').map((e) => e.id)).toEqual([
			's1', 'u1', 'a1', 't1', 'm1', 'a2', 'c1', 'x1', 'x2', 'z1',
		]);
		expect(activeBranch(entries, 'u2').map((e) => e.id)).toEqual(['s1', 'u2']);
		expect(activeBranch(entries, null)).toEqual([]);
	});

	test('shows user, assistant, compaction and displayed custom messages only', () => {
		const transcript = transcriptFromEntries(entries, 'z1');
		expect(transcript.items.map((item) => item.kind)).toEqual([
			'user', 'assistant', 'assistant', 'compaction', 'custom',
		]);
		const first = transcript.items[0];
		expect(first).toMatchObject({ kind: 'user', entryId: 'u1', parentId: 's1', key: 'user:2' });
		expect(transcript.results.call1).toEqual({ text: 'Seeds.md:3: - tomato', isError: false });
		expect(transcript.running).toBe(false);
	});
});

describe('applyEvent', () => {
	test('assembles text and thinking deltas, then takes the final message', () => {
		let t = addPendingMessage(emptyTranscript, 'Hi');
		expect(t.running).toBe(true);
		t = apply(t, [
			{ type: 'agent_start' },
			{ type: 'message_start', message: { role: 'system', content: '', timestamp: 9 } },
			{ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'Hi' }], timestamp: 10 } },
			{ type: 'message_start', message: assistantMessage([], 11, { stopReason: 'pending' }) },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Hm' } },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'm.' } },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'text_start', contentIndex: 1 } },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Hel' } },
			{ type: 'message_update', usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'lo' } },
		]);
		expect(t.items.map((item) => item.key)).toEqual(['user:10', 'assistant:11']);
		expect(t.streamingKey).toBe('assistant:11');
		const streaming = t.items[1];
		expect(streaming?.kind === 'assistant' && streaming.content).toEqual([
			{ type: 'thinking', thinking: 'Hmm.' },
			{ type: 'text', text: 'Hello' },
		]);

		t = apply(t, [
			{
				type: 'message_end',
				message: assistantMessage([{ type: 'thinking', thinking: 'Hmm.' }, { type: 'text', text: 'Hello!' }], 11),
			},
			{ type: 'agent_end', messages: [], willRetry: false },
		]);
		expect(t.streamingKey).toBeNull();
		const final = t.items[1];
		expect(final?.kind === 'assistant' && assistantText(final)).toBe('Hello!');
		expect(t.running).toBe(true);
		t = apply(t, [{ type: 'agent_settled', aborted: false }]);
		expect(t.running).toBe(false);
	});

	test('tracks a tool call from start to result', () => {
		let t = apply(emptyTranscript, [
			{ type: 'agent_start' },
			{ type: 'message_start', message: assistantMessage([], 20, { stopReason: 'pending' }) },
			{
				type: 'message_update',
				usage,
				assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, id: 'call1', toolName: 'read' },
			},
			{
				type: 'message_update',
				usage,
				assistantMessageEvent: {
					type: 'toolcall_end',
					contentIndex: 0,
					toolCall: { type: 'toolCall', id: 'call1', name: 'read', arguments: { path: 'Seeds.md' } },
				},
			},
			{
				type: 'message_end',
				message: assistantMessage(
					[{ type: 'toolCall', id: 'call1', name: 'read', arguments: { path: 'Seeds.md' } }],
					20,
					{ stopReason: 'toolUse' },
				),
			},
			{ type: 'tool_execution_start', toolCallId: 'call1', toolName: 'read', args: { path: 'Seeds.md' } },
		]);
		expect(t.toolOutput.call1).toBe('');
		t = apply(t, [
			{
				type: 'tool_execution_update',
				toolCallId: 'call1',
				toolName: 'read',
				args: {},
				partialResult: { content: [{ type: 'text', text: '# Seeds' }] },
			},
		]);
		expect(t.toolOutput.call1).toBe('# Seeds');
		t = apply(t, [
			{
				type: 'tool_execution_end',
				toolCallId: 'call1',
				toolName: 'read',
				result: { content: [{ type: 'text', text: '# Seeds\n- tomato' }] },
				isError: false,
			},
		]);
		expect(t.toolOutput.call1).toBeUndefined();
		expect(t.results.call1).toEqual({ text: '# Seeds\n- tomato', isError: false });
		const before = t;
		t = apply(t, [
			{
				type: 'message_end',
				message: {
					role: 'toolResult',
					toolCallId: 'call1',
					toolName: 'read',
					content: [{ type: 'text', text: '# Seeds\n- tomato' }],
					isError: false,
					timestamp: 21,
				},
			},
		]);
		expect(t).toBe(before);
	});

	test('keeps errors and aborts on the message', () => {
		const t = apply(emptyTranscript, [
			{ type: 'agent_start' },
			{ type: 'message_start', message: assistantMessage([], 30, { stopReason: 'pending' }) },
			{
				type: 'message_end',
				message: assistantMessage([], 30, { stopReason: 'error', errorMessage: 'Connection refused' }),
			},
			{ type: 'message_start', message: assistantMessage([], 31, { stopReason: 'pending' }) },
			{ type: 'message_end', message: assistantMessage([{ type: 'text', text: 'Par' }], 31, { stopReason: 'aborted' }) },
			{ type: 'agent_settled', aborted: true },
		]);
		expect(t.items).toMatchObject([
			{ kind: 'assistant', stopReason: 'error', errorMessage: 'Connection refused' },
			{ kind: 'assistant', stopReason: 'aborted' },
		]);
		expect(t.running).toBe(false);
	});

	test('returns the same transcript for events that change nothing', () => {
		const t = apply(emptyTranscript, [{ type: 'turn_start' }]);
		expect(t).toBe(emptyTranscript);
	});
});
