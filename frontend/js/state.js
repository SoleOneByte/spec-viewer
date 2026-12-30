export const state = {
  rootPath: null,
  rootName: '',
  isSingleFile: false,       // true when previewing a standalone .md file without loading its parent folder
  files: [],                 // DocEntry[] of active workspace (or [singleEntry] in single-file mode)
  currentPath: null,         // rel_path of currently active doc
  view: 'render',            // 'render' | 'edit' | 'split'
  splitRatio: 50,            // percentage width of left pane in split view
  docCache: new Map(),       // active workspace's rel_path -> { modified_ms, text, html, lossy_utf8 }
  drafts: new Map(),         // active workspace's rel_path -> unsaved text
  workspaceFiles: new Map(), // wsPath -> DocEntry[]
  expandedWorkspaces: new Set(), // expanded wsPath entries in sidebar
  expandedPinnedDirs: new Set(), // expanded `dir::wsPath::dirPath` entries in pinned section
  workspaceDrafts: new Map(),    // wsPath -> Map<rel_path, unsaved text>
  workspaceDocCaches: new Map(), // wsPath -> Map<rel_path, cached record>
  collapsedDirs: new Set(),      // `${wsPath}::${dirRelPath}` (or scoped) collapsed folder keys
  searchQuery: '',           // active search keyword for in-document highlighting
  prefs: {
    theme: 'system',
    doc_width: '980',
    outline_visible: true,
    sidebar_width: 250,
    outline_width: 218,
    recent_workspaces: [],
    open_files: [],
    recent_files: [],
    folder_orders: {},
    pinned_dirs: [],
  },
};

export function dirCollapseKey(wsPath, dirPath, scope = '') {
  const base = `${wsPath || ''}::${dirPath || ''}`;
  return scope ? `${scope}::${base}` : base;
}

export function folderOrderKey(wsPath, parentPath) {
  return `${wsPath || ''}::${parentPath || ''}`;
}

export function pinEntryKey(kind, wsPath, dirPath = '') {
  return kind === 'ws' ? `ws::${wsPath || ''}` : `dir::${wsPath || ''}::${dirPath || ''}`;
}

export function isDirectoryPinned(st, kind, wsPath, dirPath = '') {
  const list = st?.prefs?.pinned_dirs;
  if (!Array.isArray(list) || !wsPath) return false;
  const normDir = kind === 'ws' ? '' : (dirPath || '');
  return list.some(
    (p) => p.kind === kind && p.ws_path === wsPath && (p.dir_path || '') === normDir
  );
}

export function bindWorkspaceMaps(wsPath) {
  if (!wsPath) {
    state.docCache = new Map();
    state.drafts = new Map();
    return;
  }
  if (!state.workspaceDocCaches.has(wsPath)) {
    state.workspaceDocCaches.set(wsPath, new Map());
  }
  if (!state.workspaceDrafts.has(wsPath)) {
    state.workspaceDrafts.set(wsPath, new Map());
  }
  state.docCache = state.workspaceDocCaches.get(wsPath);
  state.drafts = state.workspaceDrafts.get(wsPath);
}

export function removeWorkspaceCache(wsPath) {
  if (!wsPath) return;
  state.expandedWorkspaces.delete(wsPath);
  state.workspaceFiles.delete(wsPath);
  state.workspaceDrafts.delete(wsPath);
  state.workspaceDocCaches.delete(wsPath);
  const prefix = `${wsPath}::`;
  const pinnedPrefix = `pinned::${wsPath}::`;
  for (const key of Array.from(state.collapsedDirs)) {
    if (key.startsWith(prefix) || key.startsWith(pinnedPrefix)) {
      state.collapsedDirs.delete(key);
    }
  }
  const pinDirPrefix = `dir::${wsPath}::`;
  for (const key of Array.from(state.expandedPinnedDirs)) {
    if (key.startsWith(pinDirPrefix)) {
      state.expandedPinnedDirs.delete(key);
    }
  }
}

export function byPath(relPath) {
  if (!relPath) return null;
  return state.files.find((f) => f.rel_path === relPath) || null;
}

export function expandAncestors(relPath, wsPath = state.rootPath) {
  if (!relPath) return false;
  let changed = false;
  if (wsPath && !state.expandedWorkspaces.has(wsPath)) {
    state.expandedWorkspaces.add(wsPath);
    changed = true;
  }
  const parts = relPath.split('/');
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    if (state.collapsedDirs.delete(dirCollapseKey(wsPath, acc))) {
      changed = true;
    }
    if (state.collapsedDirs.delete(dirCollapseKey(wsPath, acc, 'pinned'))) {
      changed = true;
    }
    const pinKey = pinEntryKey('dir', wsPath, acc);
    if (
      isDirectoryPinned(state, 'dir', wsPath, acc) &&
      !state.expandedPinnedDirs.has(pinKey)
    ) {
      state.expandedPinnedDirs.add(pinKey);
      changed = true;
    }
  }
  return changed;
}

export function getWorkspaceBaseDir(st = state) {
  if (!st?.rootPath) return '';
  if (!st.isSingleFile) return st.rootPath;
  const raw = String(st.rootPath);
  const idx = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
  if (idx < 0) return '';
  if (idx === 0) return '/';
  const parent = raw.slice(0, idx);
  if (/^[a-z]:$/i.test(parent)) return parent + '\\';
  return parent;
}

export function resetWorkspaceState() {
  state.rootPath = null;
  state.rootName = '';
  state.isSingleFile = false;
  state.files = [];
  state.currentPath = null;
  state.docCache = new Map();
  state.drafts = new Map();
  state.searchQuery = '';
}
