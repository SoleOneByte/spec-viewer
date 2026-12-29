export const state = {
  rootPath: null,
  rootName: '',
  files: [],            // DocEntry[]: { rel_path, name, dir, size, modified_ms }
  currentPath: null,    // rel_path of currently active doc
  view: 'render',       // 'render' | 'source'
  headings: [],         // HTMLElement[]
  docCache: new Map(),  // rel_path -> { modified_ms, text, html, lossy_utf8 }
  prefs: {
    theme: 'system',
    doc_width: '980',
    outline_visible: true,
    recent_workspaces: [],
  },
};

export function byPath(relPath) {
  if (!relPath) return null;
  return state.files.find((f) => f.rel_path === relPath) || null;
}

export function resetWorkspaceState() {
  state.rootPath = null;
  state.rootName = '';
  state.files = [];
  state.currentPath = null;
  state.headings = [];
  state.docCache.clear();
}
