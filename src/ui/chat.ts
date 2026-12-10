import { ButtonComponent, Component, type HoverParent, Keymap, Notice, setTooltip } from 'obsidian';
import { chatTitle } from '../chat/text';
import { firstUserText, type Transcript, type TranscriptItem, type UserItem } from '../chat/transcript';
import type { ChatState, ChatStatus } from '../pi/chat-runtime';
import type { ModelInfo } from '../pi/types';
import { Composer } from './composer';
import { iconButton } from './icon-button';
import { AssistantMessageView, type MessageContext, UserMessageView } from './message';

export interface ChatScreenContext extends Omit<MessageContext, 'edit' | 'onResize' | 'isRunning'> {
	/** Owner of page previews for links in the chat. */
	hoverParent: HoverParent;
	hoverSource: string;
	back(): void;
	newChat(): void;
	send(text: string): Promise<void>;
	stop(): Promise<void>;
	edit(item: UserItem, text: string): Promise<void>;
	/** The models Pi can run. */
	models(): Promise<ModelInfo[]>;
	/** Switches the chat's model. */
	setModel(provider: string, modelId: string): Promise<void>;
	/** Starts the chat's Pi again after it stopped. */
	restart(): void;
}

/** A message or marker in the transcript. */
interface ItemView {
	readonly el: HTMLElement;
	destroy(): void;
}

type Rendered =
	| { kind: 'user'; view: UserMessageView }
	| { kind: 'assistant'; view: AssistantMessageView }
	| { kind: 'custom' | 'compaction'; view: ItemView };

/** Within this distance from the end, new content keeps the chat scrolled to the end. */
const STICK_PX = 40;

/** One open chat: header, transcript and composer. */
export class ChatScreen extends Component {
	readonly el: HTMLElement;
	private titleEl: HTMLElement;
	private scrollEl: HTMLElement;
	private messagesEl: HTMLElement;
	private statusEl: HTMLElement;
	private composer: Composer;
	/** Shown instead of the composer while Pi starts, or after it stopped. */
	private footerStatusEl: HTMLElement;
	/** The model picker below the composer. */
	private modelEl: HTMLElement;
	private modelSelect: HTMLSelectElement;
	/** The models Pi offers, loaded once. */
	private models: ModelInfo[] | null = null;
	private currentModel: ModelInfo | null = null;
	private shownStatus: ChatStatus | null = null;
	private views = new Map<string, Rendered>();
	private transcript: Transcript | null = null;
	private messageContext: MessageContext;
	private stickToEnd = true;
	private lastScrollTop = 0;

	constructor(
		parent: HTMLElement,
		private context: ChatScreenContext,
	) {
		super();
		this.el = parent.createDiv({ cls: 'pi-chat-screen' });
		const header = this.el.createDiv({ cls: 'nav-header pi-chat-header' });
		iconButton(header, 'arrow-left', 'Back to chats', () => context.back(), 'nav-action-button');
		this.titleEl = header.createDiv({ cls: 'pi-chat-title' });
		iconButton(header, 'plus', 'New chat', () => context.newChat(), 'nav-action-button');
		this.scrollEl = this.el.createDiv({ cls: 'pi-chat-transcript' });
		this.messagesEl = this.scrollEl.createDiv({ cls: 'pi-chat-messages' });
		this.statusEl = this.scrollEl.createDiv({ cls: 'pi-chat-note pi-chat-activity' });
		this.composer = new Composer(this.el, {
			send: async (text) => {
				// Follow the answer to a new message.
				this.stickToEnd = true;
				await context.send(text);
			},
			stop: () => context.stop(),
		});
		this.footerStatusEl = this.el.createDiv({ cls: 'pi-chat-footer-status' });
		this.modelEl = this.el.createDiv({ cls: 'pi-chat-model' });
		this.modelSelect = this.modelEl.createEl('select', { attr: { 'aria-label': 'Model' } });
		this.modelSelect.addEventListener('change', () => void this.onModelChange());
		this.messageContext = {
			app: context.app,
			settings: () => context.settings(),
			isRunning: () => this.transcript?.running ?? false,
			edit: async (item, text) => {
				await context.edit(item, text);
				this.scrollToEnd();
			},
			onResize: () => this.keepEndInView(),
		};
	}

	onload() {
		this.registerDomEvent(this.scrollEl, 'scroll', () => this.onScroll());
		this.registerDomEvent(this.scrollEl, 'click', (evt) => this.onLinkClick(evt));
		this.registerDomEvent(this.scrollEl, 'mouseover', (evt) => this.onLinkHover(evt));
	}

	onunload() {
		for (const rendered of this.views.values()) rendered.view.destroy();
		this.views.clear();
	}

	/** Shows a chat, or that one is being opened when `state` is null. */
	update(state: ChatState | null) {
		const status: ChatStatus = state?.status ?? { kind: 'starting' };
		if (status !== this.shownStatus) {
			this.shownStatus = status;
			this.renderStatus(status);
		}
		const model = state?.model ?? null;
		if (model !== this.currentModel) {
			this.currentModel = model;
			this.renderModel();
		}
		if (status.kind === 'ready' && !this.models) void this.loadModels();
		if (!state) {
			this.titleEl.setText('');
			this.renderItems(null);
			return;
		}
		const { transcript } = state;
		const title = chatTitle(state.sessionName, firstUserText(transcript));
		if (this.titleEl.getText() !== title) {
			this.titleEl.setText(title);
			setTooltip(this.titleEl, title, { delay: 500 });
		}
		this.composer.setRunning(transcript.running);
		if (transcript === this.transcript) return;
		this.transcript = transcript;
		this.el.toggleClass('is-running', transcript.running);
		this.renderItems(transcript);
		const activity =
			transcript.activity === 'compacting'
				? 'Compacting the conversation…'
				: transcript.activity === 'retrying'
					? 'Retrying…'
					: transcript.running && !showsProgress(transcript)
						? 'Responding…'
						: '';
		this.statusEl.setText(activity);
		this.statusEl.toggle(!!activity);
		this.keepEndInView();
	}

	private renderStatus(status: ChatStatus) {
		const ready = status.kind === 'ready';
		this.composer.el.toggle(ready);
		this.modelEl.toggle(ready);
		this.footerStatusEl.toggle(!ready);
		this.footerStatusEl.empty();
		if (ready) return;
		const box = this.footerStatusEl.createDiv({ cls: 'pane-empty' });
		if (status.kind === 'starting') {
			box.setText('Starting Pi…');
			return;
		}
		box.createDiv({ text: status.message });
		if (status.detail) box.createDiv({ cls: 'pi-chat-status-detail', text: status.detail });
		new ButtonComponent(box.createDiv({ cls: 'pane-empty-actions' }))
			.setButtonText('Restart')
			.onClick(() => this.context.restart());
	}

	/** Shows the end of the chat, e.g. when it is opened. */
	scrollToEnd() {
		this.stickToEnd = true;
		this.keepEndInView();
	}

	focusComposer() {
		this.composer.focus();
	}

	applySettings() {
		const settings = this.context.settings();
		for (const rendered of this.views.values()) {
			if (rendered.kind !== 'assistant') continue;
			rendered.view.setExpanded('thinking', settings.expandThinking);
			rendered.view.setExpanded('toolCall', settings.expandToolCalls);
		}
		this.keepEndInView();
	}

	/** Clears the transcript, before another chat is shown. */
	reset() {
		for (const [key, rendered] of this.views) this.remove(key, rendered);
		this.transcript = null;
		this.stickToEnd = true;
	}

	private async loadModels() {
		try {
			this.models = await this.context.models();
			this.renderModel();
		} catch {
			// Pi isn't up yet; the next state change tries again.
		}
	}

	/** Rebuilds the picker: the chat's model first, then the rest of Pi's models. */
	private renderModel() {
		const select = this.modelSelect;
		select.empty();
		const current = this.currentModel;
		if (current) select.createEl('option', { value: modelValue(current), text: current.name });
		for (const model of this.models ?? []) {
			if (current && model.provider === current.provider && model.id === current.id) continue;
			select.createEl('option', { value: modelValue(model), text: model.name });
		}
		if (current) select.value = modelValue(current);
	}

	private async onModelChange() {
		const value = this.modelSelect.value;
		const slash = value.indexOf('/');
		if (slash < 0) return;
		try {
			await this.context.setModel(value.slice(0, slash), value.slice(slash + 1));
		} catch (error) {
			new Notice(`Couldn't switch the model: ${error instanceof Error ? error.message : String(error)}`);
			this.renderModel();
		}
	}

	/** Updates the messages that changed and leaves the rest of the DOM alone. */
	private renderItems(transcript: Transcript | null) {
		const keys = new Set<string>();
		let previous: HTMLElement | null = null;
		for (const item of transcript?.items ?? []) {
			keys.add(item.key);
			let rendered = this.views.get(item.key);
			if (rendered && rendered.kind !== item.kind) {
				this.remove(item.key, rendered);
				rendered = undefined;
			}
			rendered ??= this.create(item);
			this.views.set(item.key, rendered);
			if (rendered.kind === 'user' && item.kind === 'user') rendered.view.update(item);
			else if (rendered.kind === 'assistant' && item.kind === 'assistant' && transcript) {
				rendered.view.update(item, transcript);
			}
			const next: ChildNode | null = previous ? previous.nextSibling : this.messagesEl.firstChild;
			if (rendered.view.el !== next) this.messagesEl.insertBefore(rendered.view.el, next);
			previous = rendered.view.el;
		}
		for (const [key, rendered] of this.views) {
			if (!keys.has(key)) this.remove(key, rendered);
		}
	}

	private create(item: TranscriptItem): Rendered {
		const parent = createDiv();
		switch (item.kind) {
			case 'user':
				return { kind: 'user', view: new UserMessageView(parent, this.messageContext) };
			case 'assistant':
				return { kind: 'assistant', view: new AssistantMessageView(parent, this.messageContext) };
			case 'custom':
				return {
					kind: 'custom',
					view: simpleView(parent.createDiv({ cls: 'pi-chat-message pi-chat-custom', text: item.text })),
				};
			case 'compaction': {
				const el = parent.createDiv({ cls: 'pi-chat-divider', text: 'Earlier messages were summarized' });
				setTooltip(el, item.summary, { delay: 500 });
				return { kind: 'compaction', view: simpleView(el) };
			}
		}
	}

	private remove(key: string, rendered: Rendered) {
		rendered.view.destroy();
		rendered.view.el.remove();
		this.views.delete(key);
	}

	private onScroll() {
		const el = this.scrollEl;
		const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
		// Only scrolling up leaves the end. Content growing above can move scrollTop down a little.
		if (atEnd || el.scrollTop < this.lastScrollTop) this.stickToEnd = atEnd;
		this.lastScrollTop = el.scrollTop;
	}

	private keepEndInView() {
		if (!this.stickToEnd) return;
		this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
		this.lastScrollTop = this.scrollEl.scrollTop;
	}

	private internalLink(evt: MouseEvent): { el: HTMLElement; href: string } | null {
		const target = evt.target;
		if (!(target instanceof Element)) return null;
		const el = target.closest<HTMLElement>('a.internal-link');
		const href = el?.dataset.href ?? el?.getAttr('href');
		return el && href ? { el, href } : null;
	}

	private onLinkClick(evt: MouseEvent) {
		const link = this.internalLink(evt);
		if (!link) return;
		evt.preventDefault();
		void this.context.app.workspace.openLinkText(link.href, '', Keymap.isModEvent(evt));
	}

	private onLinkHover(evt: MouseEvent) {
		const link = this.internalLink(evt);
		if (!link) return;
		this.context.app.workspace.trigger('hover-link', {
			event: evt,
			source: this.context.hoverSource,
			hoverParent: this.context.hoverParent,
			targetEl: link.el,
			linktext: link.href,
			sourcePath: '',
		});
	}
}

/** Whether the message being streamed shows anything yet. */
function showsProgress(transcript: Transcript): boolean {
	const last = transcript.items[transcript.items.length - 1];
	return (
		transcript.streamingKey !== null &&
		last?.key === transcript.streamingKey &&
		last.kind === 'assistant' &&
		last.content.length > 0
	);
}

function simpleView(el: HTMLElement): ItemView {
	return { el, destroy: () => undefined };
}

function modelValue(model: ModelInfo): string {
	return `${model.provider}/${model.id}`;
}
