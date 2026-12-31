import { $, esc, fmtSize, toast } from './utils.js';
import {
  checkUpdate,
  formatError,
  getAppVersion,
  installUpdate,
  subscribeUpdaterProgress,
} from './ipc.js';

const SKIPPED_VERSION_KEY = 'spec-viewer:skipped-update-version';

function formatReleaseDate(raw) {
  if (!raw) return '';
  const cleaned = String(raw).replace(/\s+\+00:00:00$/, 'Z');
  const d = new Date(cleaned);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function initUpdater() {
  const availBtn = $('#updateAvailBtn');
  const availText = $('#updateAvailText');
  const checkBtn = $('#checkUpdateBtn');
  const verLabel = $('#updateVerLabel');

  const modal = $('#updateModal');
  const closeBtn = $('#upCloseBtn');
  const curVerEl = $('#upCurVer');
  const nextVerEl = $('#upNextVer');
  const dateEl = $('#upDate');
  const notesEl = $('#upNotes');
  const progressWrap = $('#upProgressWrap');
  const progressFill = $('#upProgressFill');
  const progressText = $('#upProgressText');
  const progressPct = $('#upProgressPct');
  const errorEl = $('#upError');
  const skipBtn = $('#upSkipBtn');
  const laterBtn = $('#upLaterBtn');
  const installBtn = $('#upInstallBtn');

  let appVersion = '0.1.1';
  let latestUpdate = null;
  let checking = false;
  let installing = false;

  const syncVersionBadges = () => {
    const label = `v${appVersion}`;
    if (verLabel) verLabel.textContent = label;
    const wVer = $('#wAppVer');
    if (wVer) wVer.textContent = label;
  };

  getAppVersion()
    .then((v) => {
      if (v) {
        appVersion = String(v);
        syncVersionBadges();
      }
    })
    .catch(() => {});

  const updateAvailPill = () => {
    if (!availBtn) return;
    if (latestUpdate) {
      availBtn.hidden = false;
      if (availText) availText.textContent = `v${latestUpdate.version}`;
      availBtn.title = `发现新版本 v${latestUpdate.version}，点击查看并更新`;
    } else {
      availBtn.hidden = true;
    }
  };

  const resetInstallUi = () => {
    if (progressWrap) progressWrap.hidden = true;
    if (progressFill) progressFill.style.width = '0%';
    if (progressText) progressText.textContent = '准备下载更新…';
    if (progressPct) progressPct.textContent = '';
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (installBtn) {
      installBtn.disabled = false;
      installBtn.textContent = '立即更新并重启';
    }
    if (skipBtn) skipBtn.disabled = false;
    if (laterBtn) laterBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  };

  const openModal = (info) => {
    if (!modal || !info) return;
    latestUpdate = info;
    updateAvailPill();

    if (curVerEl) curVerEl.textContent = `v${info.current_version || appVersion}`;
    if (nextVerEl) nextVerEl.textContent = `v${info.version}`;

    const formattedDate = formatReleaseDate(info.date);
    if (dateEl) {
      dateEl.textContent = formattedDate ? `发布于 ${formattedDate}` : '';
      dateEl.hidden = !formattedDate;
    }

    if (notesEl) {
      const body = (info.body || '').trim();
      notesEl.innerHTML = body
        ? esc(body).replace(/\r?\n/g, '<br>')
        : '<span class="muted">本次发布包含功能优化与稳定性改进。</span>';
    }

    if (!installing) {
      resetInstallUi();
    }
    modal.classList.add('show');
  };

  const closeModal = () => {
    if (installing) return;
    modal?.classList.remove('show');
  };

  const check = async ({ manual = false } = {}) => {
    if (installing) {
      if (latestUpdate) openModal(latestUpdate);
      return;
    }
    if (checking) return;
    checking = true;
    if (manual) {
      toast('正在检查更新…');
    }

    try {
      const info = await checkUpdate();
      if (info && info.version) {
        latestUpdate = info;
        updateAvailPill();
        let skipped = '';
        try {
          skipped = localStorage.getItem(SKIPPED_VERSION_KEY) || '';
        } catch {}
        if (manual || skipped !== info.version) {
          openModal(info);
        }
      } else {
        latestUpdate = null;
        updateAvailPill();
        if (manual) {
          toast(`当前已是最新版本（v${appVersion}）`);
        }
      }
    } catch (err) {
      if (manual) {
        toast('检查更新失败：' + formatError(err));
      } else {
        console.debug('background update check skipped:', err);
      }
    } finally {
      checking = false;
    }
  };

  const startInstall = async () => {
    if (installing || !latestUpdate) return;
    installing = true;
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (progressWrap) progressWrap.hidden = false;
    if (progressFill) progressFill.style.width = '4%';
    if (progressText) progressText.textContent = '正在连接更新服务器…';
    if (progressPct) progressPct.textContent = '0%';
    if (installBtn) {
      installBtn.disabled = true;
      installBtn.textContent = '正在下载更新…';
    }
    if (skipBtn) skipBtn.disabled = true;
    if (laterBtn) laterBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    try {
      await installUpdate();
      if (progressFill) progressFill.style.width = '100%';
      if (progressPct) progressPct.textContent = '100%';
      if (progressText) progressText.textContent = '更新安装完成，正在重启应用…';
      if (installBtn) installBtn.textContent = '正在重启…';
    } catch (err) {
      installing = false;
      if (installBtn) {
        installBtn.disabled = false;
        installBtn.textContent = '重试更新';
      }
      if (skipBtn) skipBtn.disabled = false;
      if (laterBtn) laterBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      if (errorEl) {
        errorEl.textContent = '更新失败：' + formatError(err);
        errorEl.hidden = false;
      }
    }
  };

  subscribeUpdaterProgress((payload) => {
    if (!payload) return;
    if (progressWrap) progressWrap.hidden = false;
    if (payload.phase === 'installing') {
      if (progressFill) progressFill.style.width = '100%';
      if (progressPct) progressPct.textContent = '100%';
      if (progressText) progressText.textContent = '下载完成，正在验证签名并安装…';
      if (installBtn) installBtn.textContent = '正在安装…';
      return;
    }
    const pct = typeof payload.percent === 'number' ? payload.percent : null;
    if (pct != null) {
      if (progressFill) progressFill.style.width = `${Math.max(4, pct)}%`;
      if (progressPct) progressPct.textContent = `${pct}%`;
    }
    if (progressText) {
      if (payload.total && payload.total > 0) {
        progressText.textContent = `正在下载更新：${fmtSize(payload.downloaded)} / ${fmtSize(payload.total)}`;
      } else if (payload.downloaded > 0) {
        progressText.textContent = `正在下载更新：${fmtSize(payload.downloaded)}`;
      } else {
        progressText.textContent = '正在下载更新包…';
      }
    }
  }).catch(() => {});

  availBtn?.addEventListener('click', () => {
    if (latestUpdate) openModal(latestUpdate);
    else check({ manual: true });
  });

  checkBtn?.addEventListener('click', () => {
    const pop = $('#morePop');
    if (pop) pop.hidden = true;
    check({ manual: true });
  });

  closeBtn?.addEventListener('click', closeModal);
  laterBtn?.addEventListener('click', closeModal);

  skipBtn?.addEventListener('click', () => {
    if (installing) return;
    if (latestUpdate?.version) {
      try {
        localStorage.setItem(SKIPPED_VERSION_KEY, latestUpdate.version);
      } catch {}
      toast(`已跳过 v${latestUpdate.version} 弹窗提醒，仍可从顶部更新按钮手动升级`);
    }
    closeModal();
  });

  installBtn?.addEventListener('click', startInstall);

  modal?.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal?.classList.contains('show')) {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  });

  // Silent background check shortly after launch
  setTimeout(() => {
    check({ manual: false });
  }, 3500);

  return {
    check,
    getVersion: () => appVersion,
  };
}
