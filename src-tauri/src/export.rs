use std::fs;
use std::path::Path;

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
