import type {
	AgentMessage,
	AssistantContent,
	AssistantMessage,
	JsonAgentSessionEvent,
	SessionEntry,
} from '../pi/types';

export interface UserItem {
	kind: 'user';
	key: string;
	/** The session entry, once Pi has stored the message. Needed to edit it. */
	entryId: string | null;
	parentId: string | null;
	text: string;
	images: number;
}

export interface AssistantItem {
	kind: 'assistant';
	key: string;
	content: AssistantContent[];
	stopReason: AssistantMessage['stopReason'];
	errorMessage?: string;
}

/** A message an extension added and wants shown. */
export interface CustomItem {
	kind: 'custom';
	key: string;
	text: string;
}

export interface CompactionItem {
	kind: 'compaction';
	key: string;
	summary: string;
}

export type TranscriptItem = UserItem | AssistantItem | CustomItem | CompactionItem;

export interface ToolResult {
	text: string;
	isError: boolean;
}

/** What the chat shows. Treated as immutable, so the view can tell what changed by identity. */
export interface Transcript {
	items: TranscriptItem[];
	/** Key of the assistant message being streamed. It is the last item. */
	streamingKey: string | null;
	/** Results of tool calls, by tool call id. */
	results: Readonly<Record<string, ToolResult>>;
	/** Output so far of tools that are running, by tool call id. */
	toolOutput: Readonly<Record<string, string>>;
	/** Pi is responding: from sending a message until Pi settles. */
	running: boolean;
	/** What Pi is doing besides answering. */
	activity: 'compacting' | 'retrying' | null;
}

const PENDING_KEY = 'pending';

export const emptyTranscript: Transcript = {
	items: [],
	streamingKey: null,
	results: {},
	toolOutput: {},
	running: false,
	activity: null,
};

/** The entries from the root to `leafId`: the branch of the session that is shown. */
export function activeBranch(entries: SessionEntry[], leafId: string | null): SessionEntry[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const path: SessionEntry[] = [];
	const seen = new Set<string>();
	let id = leafId;
	while (id !== null && !seen.has(id)) {
		const entry = byId.get(id);
		if (!entry) break;
		seen.add(id);
		path.push(entry);
		id = entry.parentId;
	}
	return path.reverse();
}

/** Builds the transcript of the session's active branch. */
export function transcriptFromEntries(entries: SessionEntry[], leafId: string | null): Transcript {
	const items: TranscriptItem[] = [];
	const results: Record<string, ToolResult> = {};
	for (const entry of activeBranch(entries, leafId)) {
		switch (entry.type) {
			case 'message': {
				const { message } = entry;
				if (message.role === 'toolResult') {
					results[message.toolCallId] = toolResult(message.content, message.isError);
					break;
				}
				const item = messageItem(message, items);
				if (item?.kind === 'user') {
					item.entryId = entry.id;
					item.parentId = entry.parentId;
				}
				if (item) items.push(item);
				break;
			}
			case 'custom_message':
				if (entry.display) {
					items.push({ kind: 'custom', key: entry.id, text: contentText(entry.content) });
				}
				break;
			case 'compaction':
				items.push({ kind: 'compaction', key: entry.id, summary: entry.summary });
				break;
		}
	}
	return { ...emptyTranscript, items, results };
}

/** Shows a message the user just sent, before Pi has it. */
export function addPendingMessage(transcript: Transcript, text: string): Transcript {
	const item: UserItem = {
		kind: 'user',
		key: PENDING_KEY,
		entryId: null,
		parentId: null,
		text,
		images: 0,
	};
	return { ...transcript, items: [...transcript.items, item], running: true };
}

/** Takes back a message Pi didn't accept. */
export function removePendingMessage(transcript: Transcript): Transcript {
	return {
		...transcript,
		items: transcript.items.filter((item) => item.key !== PENDING_KEY),
		running: false,
	};
}

/** Applies one of Pi's session events. Events that don't change what is shown return the same object. */
export function applyEvent(transcript: Transcript, event: JsonAgentSessionEvent): Transcript {
	switch (event.type) {
		case 'agent_start':
			return transcript.running ? transcript : { ...transcript, running: true };
		case 'message_start':
			return startMessage(transcript, event.message);
		case 'message_update':
			return updateStreaming(transcript, event.assistantMessageEvent);
		case 'message_end':
			return endMessage(transcript, event.message);
		case 'tool_execution_start':
			if (event.toolCallId in transcript.results) return transcript;
			return withOutput(transcript, event.toolCallId, '');
		case 'tool_execution_update':
			if (event.toolCallId in transcript.results) return transcript;
			return withOutput(transcript, event.toolCallId, resultText(event.partialResult));
		case 'tool_execution_end':
			return withResult(transcript, event.toolCallId, {
				text: resultText(event.result),
				isError: event.isError,
			});
		case 'compaction_start':
			return { ...transcript, activity: 'compacting' };
		case 'auto_retry_start':
			return { ...transcript, activity: 'retrying' };
		case 'compaction_end':
		case 'auto_retry_end':
			return { ...transcript, activity: null };
		case 'agent_settled':
			return {
				...transcript,
				streamingKey: null,
				toolOutput: {},
				running: false,
				activity: null,
			};
		default:
			return transcript;
	}
}

function startMessage(transcript: Transcript, message: AgentMessage): Transcript {
	if (message.role === 'user') {
		const item = messageItem(message, transcript.items);
		if (!item) return transcript;
		const pending = transcript.items.findIndex((i) => i.key === PENDING_KEY);
		const items = [...transcript.items];
		if (pending >= 0) items[pending] = item;
		else items.push(item);
		return { ...transcript, items };
	}
	if (message.role === 'assistant') {
		const item = messageItem(message, transcript.items);
		if (!item) return transcript;
		return { ...transcript, items: [...transcript.items, item], streamingKey: item.key };
	}
	return transcript;
}

function endMessage(transcript: Transcript, message: AgentMessage): Transcript {
	switch (message.role) {
		case 'assistant': {
			// The final message replaces what was assembled from deltas.
			const last = transcript.items[transcript.items.length - 1];
			if (last && transcript.streamingKey !== null && last.key === transcript.streamingKey) {
				const items = [...transcript.items.slice(0, -1), assistantItem(message, last.key)];
				return { ...transcript, items, streamingKey: null };
			}
			const item = messageItem(message, transcript.items);
			if (!item) return transcript;
			return { ...transcript, items: [...transcript.items, item], streamingKey: null };
		}
		case 'toolResult':
			return withResult(transcript, message.toolCallId, toolResult(message.content, message.isError));
		case 'custom': {
			const item = messageItem(message, transcript.items);
			return item ? { ...transcript, items: [...transcript.items, item] } : transcript;
		}
		default:
			return transcript;
	}
}

type StreamEvent = Extract<JsonAgentSessionEvent, { type: 'message_update' }>['assistantMessageEvent'];

function updateStreaming(transcript: Transcript, event: StreamEvent): Transcript {
	const last = transcript.items[transcript.items.length - 1];
	if (!transcript.streamingKey || last?.key !== transcript.streamingKey || last.kind !== 'assistant') {
		return transcript;
	}
	if (!('contentIndex' in event)) return transcript;
	const index = event.contentIndex;
	const block = last.content[index];
	let next: AssistantContent | undefined;
	switch (event.type) {
		case 'text_start':
			next = { type: 'text', text: '' };
			break;
		case 'text_delta':
			next = block?.type === 'text' ? { ...block, text: block.text + event.delta } : block;
			break;
		case 'text_end':
			next = { type: 'text', text: event.content };
			break;
		case 'thinking_start':
			next = { type: 'thinking', thinking: '' };
			break;
		case 'thinking_delta':
			next =
				block?.type === 'thinking' ? { ...block, thinking: block.thinking + event.delta } : block;
			break;
		case 'thinking_end':
			next = { type: 'thinking', thinking: event.content };
			break;
		case 'toolcall_start':
			next = { type: 'toolCall', id: event.id, name: event.toolName, arguments: {} };
			break;
		case 'toolcall_end':
			next = event.toolCall;
			break;
		default:
			return transcript;
	}
	if (!next || next === block) return transcript;
	const content = [...last.content];
	content[index] = next;
	const items = [...transcript.items];
	items[items.length - 1] = { ...last, content };
	return { ...transcript, items };
}

/** The item a message is shown as, or null for messages that aren't shown. */
function messageItem(message: AgentMessage, existing: TranscriptItem[]): TranscriptItem | null {
	const key = uniqueKey(existing, `${message.role}:${message.timestamp}`);
	switch (message.role) {
		case 'user': {
			const content = message.content;
			return {
				kind: 'user',
				key,
				entryId: null,
				parentId: null,
				text: contentText(content),
				images: typeof content === 'string' ? 0 : content.filter((c) => c.type === 'image').length,
			};
		}
		case 'assistant':
			return assistantItem(message, key);
		case 'custom':
			return message.display ? { kind: 'custom', key, text: contentText(message.content) } : null;
		default:
			return null;
	}
}

function assistantItem(message: AssistantMessage, key: string): AssistantItem {
	return {
		kind: 'assistant',
		key,
		content: message.content,
		stopReason: message.stopReason,
		errorMessage: message.errorMessage,
	};
}

/** Keys come from role and timestamp, so a streamed message keeps its key once it is stored. */
function uniqueKey(items: TranscriptItem[], base: string): string {
	let key = base;
	for (let n = 2; items.some((item) => item.key === key); n++) key = `${base}#${n}`;
	return key;
}

function withOutput(transcript: Transcript, id: string, text: string): Transcript {
	if (transcript.toolOutput[id] === text) return transcript;
	return { ...transcript, toolOutput: { ...transcript.toolOutput, [id]: text } };
}

function withResult(transcript: Transcript, id: string, result: ToolResult): Transcript {
	const current = transcript.results[id];
	if (current && current.text === result.text && current.isError === result.isError) {
		return transcript;
	}
	const toolOutput = { ...transcript.toolOutput };
	delete toolOutput[id];
	return { ...transcript, results: { ...transcript.results, [id]: result }, toolOutput };
}

function toolResult(content: unknown, isError: boolean): ToolResult {
	return { text: resultText({ content }), isError };
}

/** Text of a tool result, or of a partial one: `{ content: [{ type: 'text', text }] }`. */
function resultText(result: unknown): string {
	if (!result || typeof result !== 'object') return '';
	const content = (result as { content?: unknown }).content;
	if (!Array.isArray(content)) return '';
	return content
		.flatMap((part: unknown) =>
			part &&
			typeof part === 'object' &&
			(part as { type?: unknown }).type === 'text' &&
			typeof (part as { text?: unknown }).text === 'string'
				? [(part as { text: string }).text]
				: [],
		)
		.join('\n');
}

function contentText(content: string | { type: string; text?: string }[]): string {
	if (typeof content === 'string') return content;
	return content.flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n');
}

/** Text of the chat's first user message, which names the chat until Pi does. */
export function firstUserText(transcript: Transcript): string | null {
	const first = transcript.items.find((item) => item.kind === 'user');
	return first?.kind === 'user' ? first.text : null;
}

/** The Markdown an assistant message shows: its text blocks. */
export function assistantText(item: AssistantItem): string {
	return item.content
		.flatMap((block) => (block.type === 'text' && block.text.trim() ? [block.text] : []))
		.join('\n\n');
}
