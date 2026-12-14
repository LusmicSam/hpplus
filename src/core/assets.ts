// Assets by reference: hp-asset:aN and svg[data-asset=sN] in a page, filled in for display and sharing.
const SVG_REF = /<svg data-asset="?(s\d+)"?\s*(?:\/>|><\/svg>)/g;

/** Puts assets back; `only` limits it to ids that pass (e.g. SVGs the writer pastes today). */
export function insertAssets(html: string, assets: Record<string, string>, only: (id: string) => boolean = () => true): string {
  return html
    .replace(/hp-asset:(a\d+)/g, (m, id: string) => (only(id) && assets[id] !== undefined ? assets[id] : m))
    .replace(SVG_REF, (m, id: string) => (only(id) && assets[id] !== undefined ? assets[id] : m));
}
