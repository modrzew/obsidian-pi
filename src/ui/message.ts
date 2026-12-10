import { type App, ButtonComponent, Notice } from 'obsidian';
import { stripAnsi } from '../chat/text';
import { type AssistantItem, assistantText, type Transcript, type UserItem } from '../chat/transcript';
import type { PiChatSettings } from '../settings';
import { ThinkingBlock, ToolBlock } from './collapsible';
import { iconButton } from './icon-button';
import { MarkdownBlock } from './markdown';

/** What message views need from the chat around them. */
export interface MessageContext {
	app: App;
	settings(): PiChatSettings;
	/** Whether Pi is responding, which rules out editing. */
	isRunning(): boolean;
	/** Replaces a user message and what follows it. Rejects when that failed. */
	edit(item: UserItem, text: string): Promise<void>;
	/** Called after content changed size, to keep the chat scrolled to the end. */
	onResize(): void;
}

/** Copies text and says whether that worked. */
function copy(text: string) {
	navigator.clipboard.writeText(text).then(
		() => new Notice('Copied to clipboard.'),
		() => new Notice("Couldn't copy to the clipboard."),
	);
}

export class UserMessageView {
	readonly el: HTMLElement;
	private item: UserItem | null = null;
	private editing = false;

	constructor(
		parent: HTMLElement,
		private context: MessageContext,
	) {
		this.el = parent.createDiv({ cls: 'pi-chat-message pi-chat-user' });
	}

	update(item: UserItem) {
		if (item === this.item) return;
		const changed = item.text !== this.item?.text || item.entryId !== this.item?.entryId;
		this.item = item;
		if (changed && !this.editing) this.render();
	}

	destroy() {}

	private render() {
		const item = this.item;
		if (!item) return;
		this.el.empty();
		const content = this.el.createDiv({ cls: 'pi-chat-user-content' });
		if (item.text.trim()) content.createDiv({ cls: 'pi-chat-user-text', text: item.text });
		if (item.images > 0) {
			content.createDiv({
				cls: 'pi-chat-note',
				text: item.images === 1 ? '1 image' : `${item.images} images`,
			});
		}
		const actions = this.el.createDiv({ cls: 'pi-chat-actions' });
		if (item.text.trim()) iconButton(actions, 'copy', 'Copy', () => copy(item.text));
		if (item.entryId) {
			iconButton(actions, 'pencil', 'Edit', () => this.startEditing(), 'pi-chat-edit-button');
		}
	}

	private startEditing() {
		const item = this.item;
		if (!item?.entryId || this.context.isRunning()) return;
		this.editing = true;
		this.el.empty();
		const editor = this.el.createDiv({ cls: 'pi-chat-edit' });
		const input = editor.createEl('textarea', { cls: 'pi-chat-input', attr: { rows: '1' } });
		input.value = item.text;
		const buttons = editor.createDiv({ cls: 'pi-chat-edit-buttons' });
		const stop = () => {
			this.editing = false;
			this.render();
			this.context.onResize();
		};
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(stop);
		const send = new ButtonComponent(buttons).setButtonText('Send').setCta();
		const submit = async () => {
			const text = input.value;
			if (!text.trim() || this.context.isRunning()) return;
			send.setDisabled(true);
			try {
				await this.context.edit(item, text);
				this.editing = false;
			} catch (error) {
				new Notice(`Couldn't edit the message: ${error instanceof Error ? error.message : String(error)}`);
				send.setDisabled(false);
			}
		};
		send.onClick(() => void submit());
		input.addEventListener('input', () => autosize(input));
		input.addEventListener('keydown', (evt) => {
			if (evt.key === 'Escape') {
				evt.preventDefault();
				stop();
			} else if (evt.key === 'Enter' && !evt.shiftKey && !evt.isComposing) {
				evt.preventDefault();
				void submit();
			}
		});
		autosize(input);
		input.focus();
		editor.scrollIntoView({ block: 'nearest' });
	}
}

/** Grows a textarea with its content. CSS caps the height. */
export function autosize(input: HTMLTextAreaElement) {
	input.setCssProps({ '--pi-chat-input-height': 'auto' });
	// scrollHeight leaves out the borders, which the height includes.
	const borders = input.offsetHeight - input.clientHeight;
	input.setCssProps({ '--pi-chat-input-height': `${input.scrollHeight + borders}px` });
}

type BlockView =
	| { type: 'text'; view: MarkdownBlock }
	| { type: 'thinking'; view: ThinkingBlock }
	| { type: 'toolCall'; view: ToolBlock };

export class AssistantMessageView {
	readonly el: HTMLElement;
	private blocksEl: HTMLElement;
	private footerEl: HTMLElement;
	private blocks: BlockView[] = [];
	private footerFor: AssistantItem | null = null;

	constructor(
		parent: HTMLElement,
		private context: MessageContext,
	) {
		this.el = parent.createDiv({ cls: 'pi-chat-message pi-chat-assistant' });
		this.blocksEl = this.el.createDiv({ cls: 'pi-chat-blocks' });
		this.footerEl = this.el.createDiv({ cls: 'pi-chat-footer' });
	}

	update(item: AssistantItem, transcript: Transcript) {
		const streaming = item.key === transcript.streamingKey;
		item.content.forEach((block, index) => {
			let current = this.blocks[index];
			if (current?.type !== block.type) {
				current = this.createBlock(block.type);
				const before = this.blocks[index]?.view.el ?? null;
				this.blocksEl.insertBefore(current.view.el, before);
				this.destroyBlock(this.blocks[index]);
				this.blocks[index] = current;
			}
			if (current.type === 'text' && block.type === 'text') {
				current.view.update(block.text, streaming);
			} else if (current.type === 'thinking' && block.type === 'thinking') {
				current.view.update(block, streaming && index === item.content.length - 1);
			} else if (current.type === 'toolCall' && block.type === 'toolCall') {
				current.view.update(
					block,
					transcript.results[block.id],
					transcript.toolOutput[block.id],
					transcript.running,
				);
			}
		});
		for (const extra of this.blocks.splice(item.content.length)) this.destroyBlock(extra);
		if (item !== this.footerFor) this.renderFooter(item, streaming);
	}

	/** Opens or closes blocks of one kind, when the setting for it changes. */
	setExpanded(kind: 'thinking' | 'toolCall', expanded: boolean) {
		for (const block of this.blocks) {
			if (block.type === kind) block.view.setExpanded(expanded);
		}
	}

	destroy() {
		for (const block of this.blocks) this.destroyBlock(block);
		this.blocks = [];
	}

	private createBlock(type: BlockView['type']): BlockView {
		const settings = this.context.settings();
		const parent = createDiv();
		switch (type) {
			case 'text':
				return { type, view: new MarkdownBlock(parent, this.context) };
			case 'thinking':
				return { type, view: new ThinkingBlock(parent, settings.expandThinking) };
			case 'toolCall':
				return { type, view: new ToolBlock(parent, settings.expandToolCalls) };
		}
	}

	private destroyBlock(block: BlockView | undefined) {
		if (!block) return;
		if (block.type === 'text') block.view.destroy();
		block.view.el.remove();
	}

	private renderFooter(item: AssistantItem, streaming: boolean) {
		this.footerFor = item;
		this.footerEl.empty();
		if (item.stopReason === 'error') {
			this.footerEl.createDiv({
				cls: 'pi-chat-error',
				text: stripAnsi(item.errorMessage ?? '') || 'Pi ran into an error.',
			});
		} else if (item.stopReason === 'aborted') {
			this.footerEl.createDiv({ cls: 'pi-chat-note', text: 'Stopped.' });
		} else if (item.stopReason === 'length') {
			this.footerEl.createDiv({ cls: 'pi-chat-note', text: 'Stopped at the output limit.' });
		}
		const text = assistantText(item);
		if (text && !streaming) {
			const actions = this.footerEl.createDiv({ cls: 'pi-chat-actions' });
			iconButton(actions, 'copy', 'Copy', () => copy(text));
		}
	}
}
