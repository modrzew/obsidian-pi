import { ButtonComponent, type HoverPopover, ItemView, Notice, type WorkspaceLeaf } from 'obsidian';
import type PiChatPlugin from '../main';
import type { ChatRuntime } from '../pi/chat-runtime';
import type { PiPool, PoolStatus } from '../pi/pool';
import { ChatScreen } from './chat';
import { ChatListScreen } from './chat-list';

export const VIEW_TYPE = 'pi-chat';

const SLOW_OPEN_MS = 200;

/** The sidebar panel: the list of chats, or one chat. Other chats keep responding in the background. */
export class PiChatView extends ItemView {
	hoverPopover: HoverPopover | null = null;
	private pool: PiPool;
	private statusEl!: HTMLElement;
	private list!: ChatListScreen;
	private chat!: ChatScreen;
	private screen: 'list' | 'chat' = 'list';
	/** The chat on screen. The pool keeps its process while it is shown. */
	private current: ChatRuntime | null = null;
	private unsubscribeCurrent: (() => void) | null = null;
	/** Counts requests to open a chat, so a slow one doesn't replace a later one. */
	private opening = 0;
	private shownStatus: PoolStatus | null = null;
	private running = new Set<string>();
	private frame: number | null = null;
	private closed = false;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: PiChatPlugin,
	) {
		super(leaf);
		this.pool = plugin.getPool();
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Pi chat';
	}

	getIcon(): string {
		return 'message-circle';
	}

	async onOpen() {
		this.closed = false;
		const root = this.contentEl;
		root.empty();
		root.addClass('pi-chat-view');
		this.statusEl = root.createDiv({ cls: 'pi-chat-status' });
		this.list = this.addChild(
			new ChatListScreen(root, {
				listSessions: () => this.pool.listSessions(),
				open: (sessionFile) => void this.show(() => this.pool.openChat(sessionFile)),
				newChat: () => void this.startNewChat(),
			}),
		);
		this.chat = this.addChild(
			new ChatScreen(root, {
				app: this.app,
				settings: () => this.plugin.settings,
				hoverParent: this,
				hoverSource: VIEW_TYPE,
				back: () => this.showList(),
				newChat: () => void this.startNewChat(),
				send: (text) => this.requireCurrent().send(text),
				stop: () => this.requireCurrent().stop(),
				edit: (item, text) => {
					if (!item.entryId) return Promise.reject(new Error('The message is not saved yet.'));
					return this.requireCurrent().edit(item.entryId, item.parentId, text);
				},
				models: () => this.pool.listModels(),
				setModel: (provider, modelId) => this.requireCurrent().setModel(provider, modelId),
				restart: () => {
					if (this.current) void this.pool.restart(this.current);
				},
			}),
		);
		this.register(this.pool.subscribe(() => this.scheduleRender()));
		this.register(this.pool.onNotice((message) => new Notice(message)));
		this.render();
		await this.pool.start();
	}

	async onClose() {
		this.closed = true;
		this.opening++;
		this.leaveCurrent();
		if (this.frame !== null) this.contentEl.win.cancelAnimationFrame(this.frame);
		this.frame = null;
	}

	/** Opens a new chat. */
	async startNewChat() {
		await this.show(() => this.pool.newChat());
	}

	applySettings() {
		this.chat?.applySettings();
	}

	/** Switches the chat screen to the chat `open` resolves to, showing that it is starting meanwhile. */
	private async show(open: () => Promise<ChatRuntime>) {
		const request = ++this.opening;
		// Let go of the current chat first: if it is idle, its process is the one the next chat gets.
		this.leaveCurrent();
		this.chat.reset();
		// Usually a chat opens in a few milliseconds. Only show that Pi is starting when it takes longer.
		const slow = window.setTimeout(() => {
			if (request !== this.opening) return;
			this.screen = 'chat';
			this.render();
		}, SLOW_OPEN_MS);
		let runtime: ChatRuntime;
		try {
			runtime = await open();
		} catch (error) {
			if (request !== this.opening) return;
			new Notice(`Couldn't open the chat: ${error instanceof Error ? error.message : String(error)}`);
			this.showList();
			return;
		} finally {
			window.clearTimeout(slow);
		}
		if (request !== this.opening || this.closed) {
			this.pool.hide(runtime);
			return;
		}
		this.screen = 'chat';
		this.current = runtime;
		this.unsubscribeCurrent = runtime.subscribe(() => this.scheduleRender());
		this.render();
		this.chat.scrollToEnd();
		this.chat.focusComposer();
	}

	private showList() {
		this.opening++;
		this.leaveCurrent();
		this.screen = 'list';
		this.render();
		void this.list.reload();
	}

	private leaveCurrent() {
		this.unsubscribeCurrent?.();
		this.unsubscribeCurrent = null;
		if (this.current) this.pool.hide(this.current);
		this.current = null;
	}

	private requireCurrent(): ChatRuntime {
		if (!this.current) throw new Error('No chat is open.');
		return this.current;
	}

	/** Chat changes come in per streamed token; the DOM is updated once per frame. */
	private scheduleRender() {
		if (this.frame !== null || this.closed) return;
		this.frame = this.contentEl.win.requestAnimationFrame(() => {
			this.frame = null;
			this.render();
		});
	}

	private render() {
		const status = this.pool.getStatus();
		if (status !== this.shownStatus) {
			const becameReady = status.kind === 'ready' && this.shownStatus?.kind !== 'ready';
			this.shownStatus = status;
			this.renderStatus(status);
			if (becameReady && this.screen === 'list') void this.list.reload();
		}
		const onList = this.screen === 'list';
		const listReady = status.kind === 'ready';
		this.statusEl.toggle(onList && !listReady);
		this.list.el.toggle(onList && listReady);
		this.chat.el.toggle(!onList);

		const running = this.pool.runningChats();
		this.list.setRunning(running);
		// A chat that stopped responding was saved, so the list may have changed.
		const files = new Set(running.map((chat) => chat.sessionFile));
		const settled = [...this.running].some((file) => !files.has(file));
		this.running = files;
		if (settled && onList && listReady) void this.list.reload();

		if (!onList) this.chat.update(this.current?.getState() ?? null);
	}

	private renderStatus(status: PoolStatus) {
		const el = this.statusEl;
		el.empty();
		const box = el.createDiv({ cls: 'pane-empty' });
		switch (status.kind) {
			case 'ready':
				return;
			case 'idle':
			case 'starting':
				box.setText('Starting Pi…');
				return;
			case 'not-installed': {
				box.createDiv({ text: "Pi isn't installed, or isn't on your PATH." });
				const line = box.createDiv();
				line.appendText('Get it at ');
				line.createEl('a', { text: 'pi.dev', href: 'https://pi.dev' });
				line.appendText('.');
				this.actionButton(box, 'Try again', () => void this.pool.start());
				return;
			}
			case 'failed':
				box.createDiv({ text: status.message });
				if (status.detail) box.createDiv({ cls: 'pi-chat-status-detail', text: status.detail });
				this.actionButton(box, 'Restart', () => void this.pool.start());
				return;
		}
	}

	private actionButton(parent: HTMLElement, text: string, onClick: () => void) {
		const actions = parent.createDiv({ cls: 'pane-empty-actions' });
		new ButtonComponent(actions).setButtonText(text).onClick(onClick);
	}
}
