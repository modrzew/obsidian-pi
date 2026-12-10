import { describe, expect, test } from 'bun:test';
import { parseSessionsStatus } from './bridge';

describe('parseSessionsStatus', () => {
	test('reads the session list', () => {
		const sessions = [
			{ path: '/s.jsonl', id: 'a', firstMessage: 'Hi', created: 1, modified: 2, messageCount: 2 },
		];
		expect(parseSessionsStatus(JSON.stringify({ requestId: '7', sessions }))).toEqual({
			requestId: '7',
			sessions,
			error: undefined,
		});
	});

	test('reads errors and ignores anything else', () => {
		expect(parseSessionsStatus('{"requestId":"1","error":"boom"}')?.error).toBe('boom');
		expect(parseSessionsStatus('not json')).toBeNull();
		expect(parseSessionsStatus(undefined)).toBeNull();
		expect(parseSessionsStatus('{"sessions":[]}')).toBeNull();
	});
});
