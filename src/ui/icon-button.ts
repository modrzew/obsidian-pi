import { setIcon, setTooltip } from 'obsidian';

/** A borderless icon button with a tooltip, like the ones in Obsidian's pane headers. */
export function iconButton(
	parent: HTMLElement,
	icon: string,
	label: string,
	onClick: () => void,
	cls = '',
): HTMLButtonElement {
	const button = parent.createEl('button', { cls: `clickable-icon ${cls}`.trim() });
	setIcon(button, icon);
	setTooltip(button, label);
	button.addEventListener('click', onClick);
	return button;
}
