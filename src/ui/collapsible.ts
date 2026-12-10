import { setIcon, setTooltip } from 'obsidian';
import { stripAnsi, summarizeArguments } from '../chat/text';
import type { ToolResult } from '../chat/transcript';
import type { ThinkingContent, ToolCall } from '../pi/types';

/** A row that expands to show more, built like the rows of the outline and search panes. */
export class Collapsible {
	readonly el: HTMLElement;
	readonly titleEl: HTMLElement;
	readonly flairEl: HTMLElement;
	readonly bodyEl: HTMLElement;
	private selfEl: HTMLElement;
	private iconEl: HTMLElement;
	private open = false;

	constructor(
		parent: HTMLElement,
		expanded: boolean,
		private onExpand: () => void,
	) {
		this.el = parent.createDiv({ cls: 'tree-item pi-chat-collapsible' });
		this.selfEl = this.el.createDiv({
			cls: 'tree-item-self is-clickable mod-collapsible',
			attr: { role: 'button', tabindex: '0' },
		});
		this.iconEl = this.selfEl.createDiv({ cls: 'tree-item-icon collapse-icon' });
		setIcon(this.iconEl, 'right-triangle');
		this.titleEl = this.selfEl.createDiv({ cls: 'tree-item-inner pi-chat-collapsible-title' });
		this.flairEl = this.selfEl
			.createDiv({ cls: 'tree-item-flair-outer' })
			.createSpan({ cls: 'tree-item-flair pi-chat-collapsible-flair' });
		this.bodyEl = this.el.createDiv({ cls: 'tree-item-children pi-chat-collapsible-body' });
		this.selfEl.addEventListener('click', () => this.setExpanded(!this.open));
		this.selfEl.addEventListener('keydown', (evt) => {
			if (evt.key !== 'Enter' && evt.key !== ' ') return;
			evt.preventDefault();
			this.setExpanded(!this.open);
		});
		this.setExpanded(expanded);
	}

	get expanded(): boolean {
		return this.open;
	}

	setExpanded(expanded: boolean) {
		this.open = expanded;
		this.el.toggleClass('is-collapsed', !expanded);
		this.iconEl.toggleClass('is-collapsed', !expanded);
		this.selfEl.setAttr('aria-expanded', String(expanded));
		this.bodyEl.toggle(expanded);
		// The body is only built while it is visible, since tool output can be long.
		if (expanded) this.onExpand();
	}
}

/** The model's thinking. */
export class ThinkingBlock {
	private collapsible: Collapsible;
	private text: string | null = null;
	private preEl: HTMLElement | null = null;

	constructor(parent: HTMLElement, expanded: boolean) {
		this.collapsible = new Collapsible(parent, expanded, () => this.renderBody());
		this.collapsible.el.addClass('pi-chat-thinking');
	}

	get el(): HTMLElement {
		return this.collapsible.el;
	}

	setExpanded(expanded: boolean) {
		this.collapsible.setExpanded(expanded);
	}

	update(block: ThinkingContent, active: boolean) {
		const text = stripAnsi(block.thinking).trim();
		const title = active ? 'Thinking…' : block.redacted && !text ? 'Thinking (redacted)' : 'Thinking';
		if (this.collapsible.titleEl.getText() !== title) this.collapsible.titleEl.setText(title);
		this.collapsible.el.toggle(active || !!text || !!block.redacted);
		if (text === this.text) return;
		this.text = text;
		this.renderBody();
	}

	private renderBody() {
		if (!this.collapsible.expanded || this.text === null) return;
		this.preEl ??= this.collapsible.bodyEl.createEl('pre', { cls: 'pi-chat-pre' });
		this.preEl.setText(this.text);
	}
}

type ToolStatus = 'running' | 'done' | 'failed' | 'none';

const STATUS: Record<ToolStatus, { icon: string; label: string } | null> = {
	running: { icon: 'loader-circle', label: 'Running' },
	done: { icon: 'check', label: 'Done' },
	failed: { icon: 'x', label: 'Failed' },
	none: null,
};

/** A tool call and its result. */
export class ToolBlock {
	private collapsible: Collapsible;
	private call: ToolCall | null = null;
	private status: ToolStatus | null = null;
	private output: string | null = null;
	private argsEl: HTMLElement | null = null;
	private outputEl: HTMLElement | null = null;

	constructor(parent: HTMLElement, expanded: boolean) {
		this.collapsible = new Collapsible(parent, expanded, () => this.renderBody());
		this.collapsible.el.addClass('pi-chat-tool');
	}

	get el(): HTMLElement {
		return this.collapsible.el;
	}

	setExpanded(expanded: boolean) {
		this.collapsible.setExpanded(expanded);
	}

	/** `output` is the partial output while the tool runs; `active` whether Pi is still responding. */
	update(call: ToolCall, result: ToolResult | undefined, output: string | undefined, active: boolean) {
		const status: ToolStatus = result
			? result.isError
				? 'failed'
				: 'done'
			: active
				? 'running'
				: 'none';
		const text = stripAnsi(result?.text ?? output ?? '');
		if (call !== this.call) {
			this.call = call;
			this.renderTitle(call);
			this.argsEl?.remove();
			this.argsEl = null;
		}
		if (status !== this.status) {
			this.status = status;
			this.renderStatus(status);
		}
		if (text !== this.output) {
			this.output = text;
			if (this.outputEl) this.outputEl.setText(text);
		}
		this.renderBody();
	}

	private renderTitle(call: ToolCall) {
		const { summary } = summarizeArguments(call.arguments);
		const titleEl = this.collapsible.titleEl;
		titleEl.empty();
		titleEl.createSpan({ cls: 'pi-chat-tool-name', text: call.name });
		if (summary) titleEl.createSpan({ cls: 'pi-chat-tool-summary', text: summary });
		setTooltip(titleEl, summary ? `${call.name} ${summary}` : call.name, { delay: 500 });
	}

	private renderStatus(status: ToolStatus) {
		const flair = this.collapsible.flairEl;
		flair.empty();
		flair.className = `tree-item-flair pi-chat-collapsible-flair pi-chat-tool-status mod-${status}`;
		const info = STATUS[status];
		if (!info) return;
		setIcon(flair, info.icon);
		flair.setAttr('aria-label', info.label);
	}

	/** Builds the body when it is visible: the arguments if the title doesn't show them all, then the output. */
	private renderBody() {
		if (!this.collapsible.expanded || !this.call) return;
		const body = this.collapsible.bodyEl;
		if (!this.argsEl) {
			const { complete } = summarizeArguments(this.call.arguments);
			this.argsEl = body.createDiv();
			if (!complete) {
				this.argsEl.createEl('pre', {
					cls: 'pi-chat-pre',
					text: JSON.stringify(this.call.arguments, null, 2),
				});
			}
			body.prepend(this.argsEl);
		}
		if (!this.outputEl && this.output) {
			this.outputEl = body.createEl('pre', { cls: 'pi-chat-pre pi-chat-tool-output' });
			this.outputEl.setText(this.output);
		}
		this.outputEl?.toggle(!!this.output);
	}
}
