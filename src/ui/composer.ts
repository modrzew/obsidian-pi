import { ButtonComponent, Notice } from 'obsidian';
import { autosize } from './message';

export interface ComposerHandlers {
	send(text: string): Promise<void>;
	stop(): Promise<void>;
}

/** Where the user writes. Enter sends, Shift+Enter adds a line. While Pi responds, the button stops it. */
export class Composer {
	readonly el: HTMLElement;
	private input: HTMLTextAreaElement;
	private button: ButtonComponent;
	private running = false;

	constructor(
		parent: HTMLElement,
		private handlers: ComposerHandlers,
	) {
		this.el = parent.createDiv({ cls: 'pi-chat-composer' });
		this.input = this.el.createEl('textarea', {
			cls: 'pi-chat-input',
			attr: { rows: '1', placeholder: 'Ask about your notes…', 'aria-label': 'Message' },
		});
		this.button = new ButtonComponent(this.el).setCta().onClick(() => void this.onButton());
		this.button.buttonEl.addClass('pi-chat-send');
		this.input.addEventListener('input', () => autosize(this.input));
		this.input.addEventListener('keydown', (evt) => {
			if (evt.key !== 'Enter' || evt.shiftKey || evt.isComposing) return;
			evt.preventDefault();
			if (!this.running) void this.send();
		});
		this.setRunning(false);
	}

	setRunning(running: boolean) {
		if (running === this.running && this.button.buttonEl.hasChildNodes()) return;
		this.running = running;
		this.button.setIcon(running ? 'square' : 'arrow-up');
		this.button.setTooltip(running ? 'Stop' : 'Send');
	}

	focus() {
		this.input.focus();
	}

	clear() {
		this.input.value = '';
		autosize(this.input);
	}

	private async onButton() {
		if (this.running) {
			try {
				await this.handlers.stop();
			} catch (error) {
				new Notice(`Couldn't stop Pi: ${message(error)}`);
			}
		} else {
			await this.send();
		}
	}

	private async send() {
		const text = this.input.value;
		if (!text.trim()) return;
		this.clear();
		try {
			await this.handlers.send(text);
		} catch (error) {
			// Give the text back, so it isn't lost.
			if (!this.input.value) {
				this.input.value = text;
				autosize(this.input);
			}
			new Notice(`Couldn't send the message: ${message(error)}`);
		}
	}
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
