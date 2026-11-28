/**
 * Opens a section of the report workspace from anywhere on the page (approval card, warnings): the workspace listens
 * for this event and switches in place (with its unsaved-changes guard). `missing` = focus the section's first empty
 * required field; `field` = focus that field.
 */
export const GOTO_EVENT = "report:goto-section";

export type GotoDetail = { section: string; field?: string | null; missing?: boolean };

export function gotoSection(section: string, opts: { field?: string | null; missing?: boolean } = {}) {
  window.dispatchEvent(new CustomEvent<GotoDetail>(GOTO_EVENT, { detail: { section, ...opts } }));
}
