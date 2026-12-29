export const state = {
  rootPath: null,
  rootName: '',
  files: [],            // DocEntry[]: { rel_path, name, dir, size, modified_ms }
  currentPath: null,    // rel_path of currently active doc
  view: 'render',       // 'render' | 'edit' | 'split'
  splitRatio: 50,       // percentage width of left pane in split view
  docCache: new Map(),  // rel_path -> { modified_ms, text, html, lossy_utf8 }
  drafts: new Map(),    // rel_path -> unsaved text
  collapsedDirs: new Set(), // collapsed folder rel_paths in sidebar tree
  workspaceCollapsed: false, // whether active workspace tree is collapsed
  prefs: {
    theme: 'system',
    doc_width: '980',
    outline_visible: true,
    sidebar_width: 250,
    outline_width: 218,
    recent_workspaces: [],
  },
};

export function byPath(relPath) {
  if (!relPath) return null;
  return state.files.find((f) => f.rel_path === relPath) || null;
}

export function expandAncestors(relPath) {
  if (!relPath) return false;
  const parts = relPath.split('/');
  let acc = '';
  let changed = false;
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    if (state.collapsedDirs.delete(acc)) {
      changed = true;
    }
  }
  return changed;
}

export function resetWorkspaceState() {
  state.rootPath = null;
  state.rootName = '';
  state.files = [];
  state.currentPath = null;
  state.docCache.clear();
  state.drafts.clear();
  state.collapsedDirs.clear();
  state.workspaceCollapsed = false;
}
