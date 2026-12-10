import { type App, PluginSettingTab, type SettingDefinitionItem } from 'obsidian';
import type PiChatPlugin from './main';

export interface PiChatSettings {
	/** Tool calls start expanded. */
	expandToolCalls: boolean;
	/** Thinking starts expanded. */
	expandThinking: boolean;
}

export const DEFAULT_SETTINGS: PiChatSettings = {
	expandToolCalls: false,
	expandThinking: false,
};

export class PiChatSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: PiChatPlugin,
	) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: 'Expand tool calls',
				desc: 'Show what each tool call did without selecting it.',
				control: { type: 'toggle', key: 'expandToolCalls' },
			},
			{
				name: 'Expand thinking',
				desc: "Show the model's thinking without selecting it.",
				control: { type: 'toggle', key: 'expandThinking' },
			},
		];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		await super.setControlValue(key, value);
		this.plugin.applySettings();
	}
}
