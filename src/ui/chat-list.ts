import { ButtonComponent, Component, moment, Notice, setTooltip } from 'obsidian';
import { chatTitle } from '../chat/text';
import type { SessionSummary } from '../pi/bridge';
import type { RunningChat } from '../pi/pool';
import { iconButton } from './icon-button';

export interface ChatListContext {
	listSessions(): Promise<SessionSummary[]>;
	open(sessionFile: string): void;
	newChat(): void;
}

/** Pi's chats in this vault, newest first. */
export class ChatListScreen extends Component {
	readonly el: HTMLElement;
	private listEl: HTMLElement;
	private sessions: SessionSummary[] | null = null;
	/** Chats that are responding. New ones may not be in Pi's list yet. */
	private running: RunningChat[] = [];
	private loads = 0;

	constructor(
		parent: HTMLElement,
		private context: ChatListContext,
	) {
		super();
		this.el = parent.createDiv({ cls: 'pi-chat-screen pi-chat-list-screen' });
		const buttons = this.el
			.createDiv({ cls: 'nav-header' })
			.createDiv({ cls: 'nav-buttons-container' });
		iconButton(buttons, 'plus', 'New chat', () => context.newChat(), 'nav-action-button');
		iconButton(buttons, 'refresh-cw', 'Refresh', () => void this.reload(), 'nav-action-button');
		this.listEl = this.el.createDiv({ cls: 'pi-chat-list' });
	}

	onload() {
		// Keeps relative times current.
		this.registerInterval(window.setInterval(() => this.render(), 60_000));
	}

	async reload() {
		const load = ++this.loads;
		try {
			const sessions = await this.context.listSessions();
			if (load !== this.loads) return;
			this.sessions = sessions;
			this.render();
		} catch (error) {
			if (load !== this.loads) return;
			new Notice(`Couldn't list the chats: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	setRunning(running: RunningChat[]) {
		const key = (chats: RunningChat[]) => JSON.stringify(chats);
		if (key(running) === key(this.running)) return;
		this.running = running;
		this.render();
	}

	private render() {
		const sessions = this.sessions;
		if (!sessions) return;
		this.listEl.empty();
		// A new chat that is answering its first message may not be saved yet.
		for (const chat of this.running) {
			if (!sessions.some((s) => s.path === chat.sessionFile)) this.row(chat.title, chat.sessionFile, null);
		}
		for (const session of sessions) {
			this.row(chatTitle(session.name, session.firstMessage), session.path, session.modified);
		}
		if (!this.listEl.hasChildNodes()) {
			const empty = this.listEl.createDiv({ cls: 'pane-empty', text: 'No chats yet.' });
			const actions = empty.createDiv({ cls: 'pane-empty-actions' });
			new ButtonComponent(actions).setButtonText('New chat').onClick(() => this.context.newChat());
		}
	}

	private row(title: string, sessionFile: string, modified: number | null) {
		const self = this.listEl.createDiv({ cls: 'tree-item' }).createDiv({
			cls: 'tree-item-self is-clickable pi-chat-list-item',
			attr: { role: 'button', tabindex: '0' },
		});
		self.createDiv({ cls: 'tree-item-inner pi-chat-list-title', text: title });
		const flair = self
			.createDiv({ cls: 'tree-item-flair-outer' })
			.createSpan({ cls: 'tree-item-flair' });
		if (this.running.some((chat) => chat.sessionFile === sessionFile)) {
			flair.setText('Responding…');
		} else if (modified !== null) {
			flair.setText(shortTime(modified));
			setTooltip(flair, moment(modified).format('LLL'));
		}
		const open = () => this.context.open(sessionFile);
		self.addEventListener('click', open);
		self.addEventListener('keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;
			evt.preventDefault();
			open();
		});
	}
}

/** How long ago, briefly: 5m, 2h, 3d, then the date. */
function shortTime(time: number): string {
	const minutes = Math.floor((Date.now() - time) / 60_000);
	if (minutes < 1) return 'now';
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d`;
	const date = moment(time);
	return date.format(date.year() === moment().year() ? 'D MMM' : 'D MMM YYYY');
}
