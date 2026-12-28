//! 离线图片识别：用系统自带的 OCR 引擎把照片转成文字，不需要任何 API Key，也不联网。
//!
//! 只有在云端视觉模型不可用时才会被调用（未配置 Key、鉴权失败、断网、超时），
//! 调用方 `ai::describe_image` 负责决定何时降级，这里只关心「给一张图，还一段文字」。

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;

use super::MAX_IMAGE_BYTES;
use crate::error::AppError;

/// base64（可带 data:image/...;base64, 前缀）→ 原始字节
fn decode_image(image_base64: &str) -> Result<Vec<u8>, AppError> {
    let raw = super::strip_data_url_prefix(image_base64.trim());
    if raw.is_empty() {
        return Err(AppError::InvalidInput("图片内容为空".to_string()));
    }
    let estimated_bytes = raw.len() / 4 * 3;
    if estimated_bytes > MAX_IMAGE_BYTES {
        return Err(AppError::InvalidInput(
            "图片超过 10MB，请压缩或裁剪后重试".to_string(),
        ));
    }
    // data URL 里的 base64 可能被换行拆开，先把空白去掉再解码
    let compact: String = raw.chars().filter(|ch| !ch.is_whitespace()).collect();
    STANDARD
        .decode(&compact)
        .or_else(|_| STANDARD_NO_PAD.decode(compact.trim_end_matches('=')))
        .map_err(|error| AppError::InvalidInput(format!("图片内容不是有效的 base64：{error}")))
}

/// 离线识别入口：返回按行拼接的纯文本，可能是空字符串（由调用方决定如何提示）
pub fn recognize(image_base64: &str) -> Result<String, AppError> {
    let bytes = decode_image(image_base64)?;
    platform::recognize(&bytes)
}

#[cfg(windows)]
mod platform {
    use super::AppError;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    /// 优先中文（简繁），再退英文：系统装了哪个就用哪个
    const LANGUAGE_TAGS: [&str; 3] = ["zh-Hans", "zh-Hant", "en-US"];

    fn to_app(error: windows::core::Error) -> AppError {
        AppError::AiUpstream(format!("系统离线识别失败：{error}"))
    }

    fn create_engine() -> Result<OcrEngine, AppError> {
        for tag in LANGUAGE_TAGS {
            let Ok(language) = Language::CreateLanguage(&HSTRING::from(tag)) else {
                continue;
            };
            if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&language) {
                return Ok(engine);
            }
        }
        OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
            AppError::AiConfig(
                "系统没有可用的 OCR 语言包，请配置视觉模型 Key 或安装系统中文 OCR 组件"
                    .to_string(),
            )
        })
    }

    pub fn recognize(bytes: &[u8]) -> Result<String, AppError> {
        let stream = InMemoryRandomAccessStream::new().map_err(to_app)?;
        let writer = DataWriter::CreateDataWriter(&stream).map_err(to_app)?;
        writer.WriteBytes(bytes).map_err(to_app)?;
        writer.StoreAsync().map_err(to_app)?.get().map_err(to_app)?;
        writer.FlushAsync().map_err(to_app)?.get().map_err(to_app)?;
        writer.DetachStream().map_err(to_app)?;
        // 写完要回到起点，否则解码器读到的是空流
        stream.Seek(0).map_err(to_app)?;

        let decoder = BitmapDecoder::CreateAsync(&stream)
            .map_err(to_app)?
            .get()
            .map_err(to_app)?;
        // OCR 只吃 BGRA8，显式转换一次，PNG / JPEG / WEBP 都走同一条路
        let bitmap = decoder
            .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied)
            .map_err(to_app)?
            .get()
            .map_err(to_app)?;

        let result = create_engine()?.RecognizeAsync(&bitmap).map_err(to_app)?.get().map_err(to_app)?;
        let text = result.Text().map_err(to_app)?.to_string_lossy();
        Ok(text.trim().to_string())
    }
}

#[cfg(not(windows))]
mod platform {
    use super::AppError;

    pub fn recognize(_bytes: &[u8]) -> Result<String, AppError> {
        Err(AppError::AiConfig(
            "当前系统不支持离线图片识别，请配置视觉模型 Key".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn smoke_reads_text_from_real_image() {
        let path = std::env::var("ZHIMAI_OCR_IMAGE").expect("需要 ZHIMAI_OCR_IMAGE");
        let bytes = std::fs::read(path).expect("读图片");
        let text = platform::recognize(&bytes).expect("识别");
        println!("OCR_RESULT={text}");
        assert!(!text.is_empty());
    }

    #[test]
    fn decode_accepts_plain_and_data_url() {
        let plain = decode_image("aGVsbG8=").expect("纯 base64");
        assert_eq!(plain, b"hello");

        let data_url = decode_image("data:image/png;base64,aGVsbG8=").expect("data URL");
        assert_eq!(data_url, b"hello");
    }

    #[test]
    fn decode_rejects_empty_and_broken() {
        assert!(decode_image("   ").is_err());
        assert!(decode_image("data:image/png;base64,").is_err());
        assert!(decode_image("这不是 base64").is_err());
    }
}
