// What a bundle of the library carries inside it (esbuild define): it cannot read the repo's files once bundled.
// Used by the bundled CLI and search tool (scripts/build.ts) and by the chat's search tool (src/chat/search-tool.ts).
import { componentSources, widgetExamples } from './catalog.js';

export function libDefines(): Record<string, string> {
  return {
    'process.env.NODE_ENV': '"production"', // React's production build only
    __HPPLUS_COMPONENTS__: JSON.stringify(componentSources()),
    __HPPLUS_WIDGET_EXAMPLES__: JSON.stringify(widgetExamples()),
  };
}
