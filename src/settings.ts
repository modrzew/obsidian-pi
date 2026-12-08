import { App, PluginSettingTab, Setting } from 'obsidian';
import PiPlugin from './main';

/** The settings this plugin saves. */
export interface PiSettings {
	/** An example text setting. */
	secret: string;
}

/** The value of each setting until the user changes it. */
export const DEFAULT_SETTINGS: PiSettings = {
	secret: 'default',
};

/** The plugin's tab in the Obsidian settings window. */
export class PiSettingTab extends PluginSettingTab {
	plugin: PiPlugin;

	constructor(app: App, plugin: PiPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Builds the tab's content each time the user opens it. */
	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		new Setting(containerEl)
			.setName('Settings #1')
			.setDesc("It's a secret")
			.addText((text) =>
				text
					.setPlaceholder('Enter your secret')
					.setValue(this.plugin.settings.secret)
					.onChange(async (value) => {
						this.plugin.settings.secret = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
