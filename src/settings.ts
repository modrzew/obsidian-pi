import { type App, DropdownComponent, PluginSettingTab, type SettingDefinitionItem } from 'obsidian';
import type PiChatPlugin from './main';

export interface PiChatSettings {
	/** Tool calls start expanded. */
	expandToolCalls: boolean;
	/** Thinking starts expanded. */
	expandThinking: boolean;
	/** Model pattern (`provider/id`) new chats run. Empty follows Pi's own configuration. */
	defaultModel: string;
}

export const DEFAULT_SETTINGS: PiChatSettings = {
	expandToolCalls: false,
	expandThinking: false,
	defaultModel: '',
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
			{
				name: 'Default model',
				desc: 'The model new chats use. "Default" follows your Pi configuration.',
				render: (setting) => {
					setting.addDropdown((dropdown) => {
						dropdown.addOption('', 'Default');
						dropdown.setValue(this.plugin.settings.defaultModel);
						dropdown.onChange(async (value) => {
							this.plugin.settings.defaultModel = value;
							await this.plugin.saveData(this.plugin.settings);
							this.plugin.applySettings();
						});
						void this.loadModelOptions(dropdown);
					});
				},
			},
		];
	}

	private async loadModelOptions(dropdown: DropdownComponent) {
		try {
			const models = await this.plugin.getPool().listModels();
			dropdown.addOptions(Object.fromEntries(models.map((model) => [`${model.provider}/${model.id}`, model.name])));
		} catch {
			// Pi isn't available; the dropdown keeps just "Default".
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		await super.setControlValue(key, value);
		this.plugin.applySettings();
	}
}
