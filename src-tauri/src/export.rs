use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use tauri::WebviewWindow;

use crate::error::AppError;
use crate::workspace::{image_mime_for_path, resolve_safe_path};

pub fn write_exported_html(target_path: &Path, html_content: &str) -> Result<(), AppError> {
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(target_path, html_content.as_bytes())?;
    Ok(())
}

pub async fn export_window_to_pdf(
    window: WebviewWindow,
    target_path: PathBuf,
) -> Result<(), AppError> {
    if target_path.as_os_str().is_empty() {
        return Err(AppError::InvalidPath("PDF 保存路径不能为空".to_string()));
    }
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let path_for_webview = target_path.clone();

    window
        .with_webview(move |webview| {
            #[cfg(target_os = "macos")]
            {
                macos_pdf::export_wkwebview_pdf(webview, path_for_webview, tx);
            }

            #[cfg(windows)]
            {
                windows_pdf::export_webview2_pdf(webview, path_for_webview, tx);
            }

            #[cfg(not(any(target_os = "macos", windows)))]
            {
                let _ = (webview, path_for_webview);
                let _ = tx.send(Err(
                    "当前平台暂不支持直接导出 PDF，请使用打印功能".to_string(),
                ));
            }
        })
        .map_err(|e| AppError::InvalidPath(format!("访问渲染视图失败: {e}")))?;

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(60))
            .map_err(|_| "导出 PDF 超时，请重试".to_string())?
    })
    .await
    .map_err(|e| AppError::InvalidPath(format!("等待 PDF 导出完成失败: {e}")))?;

    outcome.map_err(AppError::InvalidPath)
}

#[cfg(target_os = "macos")]
mod macos_pdf {
    use std::ffi::c_void;
    use std::path::PathBuf;
    use std::sync::mpsc::Sender;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{define_class, msg_send, sel, AnyThread, ClassType, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSPrintInfo, NSPrintInfoAttributeKey, NSPrintJobDisposition, NSPrintJobSavingURL,
        NSPrintSaveJob, NSPrintingPaginationMode, NSWindow,
    };
    use objc2_foundation::{NSMutableDictionary, NSObject, NSObjectProtocol, NSString, NSURL};
    use objc2_web_kit::WKWebView;
    use tauri::webview::PlatformWebview;

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct PdfExportDelegate;

        unsafe impl NSObjectProtocol for PdfExportDelegate {}

        impl PdfExportDelegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            unsafe fn did_run(
                &self,
                _operation: *mut AnyObject,
                success: Bool,
                context_info: *mut c_void,
            ) {
                if context_info.is_null() {
                    return;
                }
                let boxed = unsafe {
                    Box::from_raw(
                        context_info
                            as *mut (Retained<PdfExportDelegate>, Sender<Result<(), String>>),
                    )
                };
                let (_keepalive, tx) = *boxed;
                if success.as_bool() {
                    let _ = tx.send(Ok(()));
                } else {
                    let _ = tx.send(Err("系统生成 PDF 未完成".to_string()));
                }
            }
        }
    );

    impl PdfExportDelegate {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            unsafe { msg_send![mtm.alloc::<Self>(), init] }
        }
    }

    pub fn export_wkwebview_pdf(
        webview: PlatformWebview,
        target_path: PathBuf,
        tx: Sender<Result<(), String>>,
    ) {
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = tx.send(Err("必须在主线程执行 PDF 导出".to_string()));
            return;
        };

        let wk_ptr = webview.inner() as *const WKWebView;
        if wk_ptr.is_null() {
            let _ = tx.send(Err("WKWebView 实例不可用".to_string()));
            return;
        }

        let path_str = target_path.to_string_lossy();

        unsafe {
            let wk: &WKWebView = &*wk_ptr;
            if !wk.respondsToSelector(sel!(printOperationWithPrintInfo:)) {
                let _ = tx.send(Err("当前 macOS WebKit 版本不支持导出 PDF".to_string()));
                return;
            }

            let shared_info = NSPrintInfo::sharedPrintInfo();
            let shared_dict = shared_info.dictionary();
            let dict: Retained<NSMutableDictionary<NSPrintInfoAttributeKey, AnyObject>> = msg_send![
                NSMutableDictionary::<NSPrintInfoAttributeKey, AnyObject>::class(),
                dictionaryWithDictionary: &*shared_dict
            ];

            let ns_path = NSString::from_str(&path_str);
            let save_url = NSURL::fileURLWithPath(&ns_path);

            let _: () =
                msg_send![&dict, setObject: NSPrintSaveJob, forKey: NSPrintJobDisposition];
            let _: () = msg_send![&dict, setObject: &*save_url, forKey: NSPrintJobSavingURL];

            let print_info = NSPrintInfo::initWithDictionary(NSPrintInfo::alloc(), &dict);
            print_info.setTopMargin(36.0);
            print_info.setBottomMargin(36.0);
            print_info.setLeftMargin(36.0);
            print_info.setRightMargin(36.0);
            print_info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
            print_info.setVerticallyCentered(false);

            let print_op = wk.printOperationWithPrintInfo(&print_info);
            print_op.setShowsPrintPanel(false);
            print_op.setShowsProgressPanel(false);
            print_op.setCanSpawnSeparateThread(false);

            let host_window: Option<Retained<NSWindow>> = wk.window().or_else(|| {
                let raw_win = webview.ns_window() as *mut NSWindow;
                Retained::retain(raw_win)
            });

            if let Some(ns_win) = host_window {
                let delegate = PdfExportDelegate::new(mtm);
                let keepalive = delegate.clone();
                let ctx_ptr = Box::into_raw(Box::new((keepalive, tx))) as *mut c_void;
                print_op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                    &ns_win,
                    Some(&delegate),
                    Some(sel!(printOperationDidRun:success:contextInfo:)),
                    ctx_ptr,
                );
            } else {
                let ok = print_op.runOperation();
                if ok {
                    let _ = tx.send(Ok(()));
                } else {
                    let _ = tx.send(Err("生成 PDF 文件失败".to_string()));
                }
            }
        }
    }
}

#[cfg(windows)]
mod windows_pdf {
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::sync::mpsc::Sender;

    use tauri::webview::PlatformWebview;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2PrintSettings, ICoreWebView2_7,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, PCWSTR};

    pub fn export_webview2_pdf(
        webview: PlatformWebview,
        target_path: PathBuf,
        tx: Sender<Result<(), String>>,
    ) {
        let result: Result<(), String> = (|| unsafe {
            let core = webview
                .controller()
                .CoreWebView2()
                .map_err(|e| format!("获取 WebView2 实例失败: {e}"))?;
            let webview7: ICoreWebView2_7 = core
                .cast()
                .map_err(|e| format!("当前 WebView2 运行时不支持 PDF 导出: {e}"))?;

            let print_settings: Option<ICoreWebView2PrintSettings> = webview
                .environment()
                .cast::<ICoreWebView2Environment6>()
                .ok()
                .and_then(|env6| env6.CreatePrintSettings().ok())
                .map(|settings| {
                    let _ = settings.SetShouldPrintBackgrounds(true);
                    settings
                });

            let wide_path: Vec<u16> = target_path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();

            let tx_done = tx.clone();
            let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                if hr.is_ok() && ok {
                    let _ = tx_done.send(Ok(()));
                } else {
                    let _ = tx_done.send(Err(format!("导出 PDF 失败 ({hr:?})")));
                }
                Ok(())
            }));

            webview7
                .PrintToPdf(
                    PCWSTR(wide_path.as_ptr()),
                    print_settings.as_ref(),
                    &handler,
                )
                .map_err(|e| format!("调用 PrintToPdf 失败: {e}"))?;
            Ok(())
        })();

        if let Err(err) = result {
            let _ = tx.send(Err(err));
        }
    }
}

pub fn read_asset_as_data_url(canonical_root: &Path, rel_path: &str) -> Result<String, AppError> {
    let target = resolve_safe_path(canonical_root, rel_path)?;
    let mime = image_mime_for_path(&target)
        .ok_or_else(|| AppError::InvalidPath(format!("不支持的图片类型: {rel_path}")))?;
    let bytes = fs::read(&target)?;
    let encoded = encode_base64(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_rfc4648_base64_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }
}
