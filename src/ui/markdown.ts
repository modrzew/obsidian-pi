import { Component, MarkdownRenderer } from 'obsidian';
import type { MessageContext } from './message';

/** At most this often while streaming, Markdown is rendered again. */
const STREAM_RENDER_MS = 100;

/** Markdown of an assistant message, re-rendered at most every {@link STREAM_RENDER_MS} while it streams. */
export class MarkdownBlock {
	readonly el: HTMLElement;
	private component: Component | null = null;
	private shown: string | null = null;
	private wanted = '';
	private rendering = false;
	private timer: number | null = null;
	private lastRender = 0;
	private destroyed = false;

	constructor(
		parent: HTMLElement,
		private context: MessageContext,
	) {
		this.el = parent.createDiv({ cls: 'markdown-rendered pi-chat-markdown' });
	}

	update(text: string, streaming: boolean) {
		this.wanted = text;
		if (text === this.shown || this.rendering) return;
		if (!streaming) {
			this.clearTimer();
			void this.render();
		} else if (this.timer === null) {
			const wait = Math.max(0, this.lastRender + STREAM_RENDER_MS - Date.now());
			this.timer = window.setTimeout(() => {
				this.timer = null;
				void this.render();
			}, wait);
		}
	}

	destroy() {
		this.destroyed = true;
		this.clearTimer();
		this.component?.unload();
		this.component = null;
	}

	private clearTimer() {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
	}

	/** Renders off-screen and then swaps, so the old text stays until the new one is ready. */
	private async render() {
		if (this.destroyed || this.rendering || this.wanted === this.shown) return;
		this.rendering = true;
		const text = this.wanted;
		this.lastRender = Date.now();
		const component = new Component();
		component.load();
		const target = createDiv();
		try {
			await MarkdownRenderer.render(this.context.app, text, target, '', component);
		} finally {
			this.rendering = false;
		}
		if (this.destroyed) {
			component.unload();
			return;
		}
		this.el.replaceChildren(...Array.from(target.childNodes));
		this.component?.unload();
		this.component = component;
		this.shown = text;
		this.context.onResize();
		// Text that arrived during the render.
		if (this.wanted !== this.shown) this.update(this.wanted, true);
	}
}
