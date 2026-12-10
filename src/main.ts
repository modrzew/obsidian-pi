import { FileSystemAdapter, Plugin } from 'obsidian';
import { locatePi } from './pi/locate';
import { PiPool } from './pi/pool';
import { DEFAULT_SETTINGS, type PiChatSettings, PiChatSettingTab } from './settings';
import { PiChatView, VIEW_TYPE } from './ui/view';

export default class PiChatPlugin extends Plugin {
	settings!: PiChatSettings;
	/** Starts Pi when the chat view first opens, not on load. */
	private pool: PiPool | null = null;

	async onload() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<PiChatSettings> | null,
		);
		this.registerView(VIEW_TYPE, (leaf) => new PiChatView(leaf, this));
		this.registerHoverLinkSource(VIEW_TYPE, { display: 'Pi chat', defaultMod: true });
		this.addRibbonIcon('message-circle', 'Open Pi chat', () => void this.openView(false));
		this.addCommand({
			id: 'open-chat',
			name: 'Open chat',
			callback: () => void this.openView(false),
		});
		this.addCommand({
			id: 'new-chat',
			name: 'New chat',
			callback: () => void this.openView(true),
		});
		this.addSettingTab(new PiChatSettingTab(this.app, this));
	}

	onunload() {
		void this.pool?.dispose();
		this.pool = null;
	}

	/** The vault's Pi processes, shared by chat views. */
	getPool(): PiPool {
		if (!this.pool) {
			const adapter = this.app.vault.adapter;
			if (!(adapter instanceof FileSystemAdapter)) throw new Error('Pi Chat needs a vault on disk.');
			this.pool = new PiPool(adapter.getBasePath(), locatePi, () => this.settings.defaultModel);
		}
		return this.pool;
	}

	/** Applies changed settings to open chats. */
	applySettings() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof PiChatView) leaf.view.applySettings();
		}
	}

	private async openView(newChat: boolean) {
		const leaf = await this.app.workspace.ensureSideLeaf(VIEW_TYPE, 'right', {
			active: true,
			reveal: true,
		});
		await leaf.loadIfDeferred();
		if (newChat && leaf.view instanceof PiChatView) await leaf.view.startNewChat();
	}
}
