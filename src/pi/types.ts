// Types of Pi's RPC protocol. Type-only: the SDK package is a devDependency and must never be bundled.
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
	SessionEntry,
	SessionMessageEntry,
} from '@earendil-works/pi-coding-agent';

export type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
	RpcSessionState,
	SessionEntry,
};

/** Any message Pi stores or streams. */
export type AgentMessage = SessionMessageEntry['message'];
export type UserMessage = Extract<AgentMessage, { role: 'user' }>;
export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>;
export type ToolResultMessage = Extract<AgentMessage, { role: 'toolResult' }>;
export type AssistantContent = AssistantMessage['content'][number];
export type TextContent = Extract<AssistantContent, { type: 'text' }>;
export type ThinkingContent = Extract<AssistantContent, { type: 'thinking' }>;
export type ToolCall = Extract<AssistantContent, { type: 'toolCall' }>;

/** A model Pi can run, reduced to what the UI shows and sends back. */
export interface ModelInfo {
	provider: string;
	id: string;
	name: string;
}

/** RPC mode adds this event when an extension handler throws. */
export interface ExtensionErrorEvent {
	type: 'extension_error';
	extensionPath: string;
	event: string;
	error: string;
}

/** Anything Pi writes to stdout in RPC mode. */
export type PiRecord =
	| RpcResponse
	| JsonAgentSessionEvent
	| RpcExtensionUIRequest
	| ExtensionErrorEvent;

/** Successful response data of a command, by command type. */
export type ResponseData<C extends RpcCommand['type']> =
	Extract<RpcResponse, { command: C; success: true }> extends { data: infer D }
		? D
		: undefined;

/** RPC commands without the `id`, which the process assigns. */
export type Command = RpcCommand extends infer C
	? C extends RpcCommand
		? Omit<C, 'id'>
		: never
	: never;
