use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::error::AppError;

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub date: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateProgressPayload {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub phase: &'static str,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<tauri_plugin_updater::Update>>);

#[cfg(any(target_os = "android", target_os = "ios"))]
#[derive(Default)]
pub struct PendingUpdate;

pub fn calc_progress_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|&t| t > 0)?;
    let pct = downloaded.saturating_mul(100) / total;
    Some(pct.min(100) as u8)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn format_updater_error(err: tauri_plugin_updater::Error) -> AppError {
    use tauri_plugin_updater::Error as UpdaterError;

    let msg = match err {
        UpdaterError::ReleaseNotFound => {
            "暂未找到已发布的线上版本（GitHub Releases 中尚无 latest.json）".to_string()
        }
        UpdaterError::TargetNotFound(target) => {
            format!("最新 Release 暂未包含当前系统架构的安装包（{target}）")
        }
        UpdaterError::TargetsNotFound(targets) => {
            format!("最新 Release 暂未包含当前系统架构的安装包（{}）", targets.join(", "))
        }
        UpdaterError::Reqwest(e) => {
            if e.is_timeout() {
                "连接更新服务器超时，请检查网络连接".to_string()
            } else if e.is_connect() {
                "无法连接 GitHub 更新服务器，请检查网络或代理设置".to_string()
            } else {
                format!("网络请求失败：{e}")
            }
        }
        UpdaterError::Network(detail) => format!("网络请求失败：{detail}"),
        UpdaterError::Minisign(e) => format!("更新包签名校验失败：{e}"),
        UpdaterError::SignedVersionMismatch { signed, announced } => {
            format!("更新包签名版本不匹配（签名 {signed}，清单 {announced}）")
        }
        UpdaterError::MissingSignedVersion => "更新包缺少签名版本信息".to_string(),
        UpdaterError::TempDirNotOnSameMountPoint => {
            "临时目录与应用不在同一磁盘分区，请将应用安装到「应用程序」目录后重试".to_string()
        }
        other => other.to_string(),
    };
    AppError::Updater(msg)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn check_for_update(
    app: &AppHandle,
    pending: &State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    use tauri_plugin_updater::UpdaterExt;

    let updater = app.updater().map_err(format_updater_error)?;
    let maybe_update = updater.check().await.map_err(format_updater_error)?;

    let mut guard = pending.0.lock().expect("pending update lock poisoned");
    match maybe_update {
        Some(update) => {
            let info = UpdateInfo {
                current_version: update.current_version.clone(),
                version: update.version.clone(),
                date: update.date.map(|d| d.to_string()),
                body: update.body.clone(),
            };
            *guard = Some(update);
            Ok(Some(info))
        }
        None => {
            *guard = None;
            Ok(None)
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn check_for_update(
    _app: &AppHandle,
    _pending: &State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    Ok(None)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn download_and_install_update(
    app: AppHandle,
    window: WebviewWindow,
    pending: &State<'_, PendingUpdate>,
) -> Result<(), AppError> {
    use tauri_plugin_updater::UpdaterExt;

    let cached = {
        let mut guard = pending.0.lock().expect("pending update lock poisoned");
        guard.take()
    };

    let update = match cached {
        Some(u) => u,
        None => {
            let updater = app.updater().map_err(format_updater_error)?;
            updater
                .check()
                .await
                .map_err(format_updater_error)?
                .ok_or_else(|| AppError::Updater("当前已是最新版本，无需更新".to_string()))?
        }
    };

    let win_label = window.label().to_string();
    let app_chunk = app.clone();
    let label_chunk = win_label.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    let app_finish = app.clone();
    let label_finish = win_label;

    let _ = app.emit_to(
        window.label(),
        "updater://progress",
        UpdateProgressPayload {
            downloaded: 0,
            total: None,
            percent: Some(0),
            phase: "downloading",
        },
    );

    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let now = Instant::now();
                let is_done = content_len.map(|t| downloaded >= t).unwrap_or(false);
                if is_done || now.duration_since(last_emit) >= Duration::from_millis(80) {
                    last_emit = now;
                    let _ = app_chunk.emit_to(
                        &label_chunk,
                        "updater://progress",
                        UpdateProgressPayload {
                            downloaded,
                            total: content_len,
                            percent: calc_progress_percent(downloaded, content_len),
                            phase: "downloading",
                        },
                    );
                }
            },
            move || {
                let _ = app_finish.emit_to(
                    &label_finish,
                    "updater://progress",
                    UpdateProgressPayload {
                        downloaded: 0,
                        total: None,
                        percent: Some(100),
                        phase: "installing",
                    },
                );
            },
        )
        .await
        .map_err(format_updater_error)?;

    // Give frontend a brief moment to display "正在重启应用…" before relaunching
    let app_restart = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(350));
        app_restart.restart();
    });

    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn download_and_install_update(
    _app: AppHandle,
    _window: WebviewWindow,
    _pending: &State<'_, PendingUpdate>,
) -> Result<(), AppError> {
    Err(AppError::Updater("当前平台不支持自动更新".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_bounded_progress_percent() {
        assert_eq!(calc_progress_percent(0, None), None);
        assert_eq!(calc_progress_percent(0, Some(0)), None);
        assert_eq!(calc_progress_percent(0, Some(1000)), Some(0));
        assert_eq!(calc_progress_percent(250, Some(1000)), Some(25));
        assert_eq!(calc_progress_percent(1200, Some(1000)), Some(100));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    #[test]
    fn formats_release_not_found_without_invalid_path_prefix() {
        let err = format_updater_error(tauri_plugin_updater::Error::ReleaseNotFound);
        let msg = err.to_string();
        assert!(!msg.contains("非法路径访问"));
        assert!(msg.contains("latest.json"));
    }
}
