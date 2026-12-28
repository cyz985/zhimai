//! 局域网同步中枢：电脑端缓存一份整库快照并提供 HTTP 协商接口，手机端靠 UDP 广播找到它。

use std::net::UdpSocket;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::config;
use crate::db::data_dir;
use crate::error::AppError;

pub const SYNC_TCP_PORT: u16 = 47811;
pub const SYNC_UDP_PORT: u16 = 47812;
const BEACON_PREFIX: &str = "ZHIMAI_SYNC1:";
const HUB_FILE_NAME: &str = "sync-hub.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSnapshot {
    pub hash: String,
    pub snapshot: String,
    pub updated_at: String,
}

pub struct SyncHub {
    pub code: String,
    pub state: Mutex<Option<StoredSnapshot>>,
    path: PathBuf,
}

fn hub_path() -> PathBuf {
    data_dir().join(HUB_FILE_NAME)
}

/// 同步码读一次：已是 6 位数字就沿用，否则生成一份写回 config.json 长期固定。
pub fn load_or_create_code() -> Result<String, AppError> {
    let mut stored = config::load();
    if let Some(code) = stored.sync_code.as_deref() {
        if code.len() == 6 && code.chars().all(|value| value.is_ascii_digit()) {
            return Ok(code.to_string());
        }
    }

    let mut bytes = [0u8; 4];
    getrandom::getrandom(&mut bytes)
        .map_err(|error| AppError::Application(format!("同步码生成失败：{error}")))?;
    let code = format!("{:06}", u32::from_le_bytes(bytes) % 1_000_000);
    stored.sync_code = Some(code.clone());
    config::save(&stored)?;
    Ok(code)
}

impl SyncHub {
    pub fn new(code: String) -> Self {
        Self::with_path(code, hub_path())
    }

    fn with_path(code: String, path: PathBuf) -> Self {
        let state = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<StoredSnapshot>(&text).ok());
        Self {
            code,
            state: Mutex::new(state),
            path,
        }
    }

    /// 原子写回快照；失败只影响下次启动的缓存，不影响本次同步结果
    fn persist(&self, state: &Option<StoredSnapshot>) {
        let Ok(text) = serde_json::to_string(state) else {
            return;
        };
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let temp = self.path.with_extension("json.tmp");
        if std::fs::write(&temp, text).is_ok() {
            let _ = std::fs::rename(&temp, &self.path);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRequest {
    pub code: String,
    pub device: String,
    pub content_hash: String,
    pub base_hash: Option<String>,
    pub is_empty: bool,
    pub snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReply {
    pub action: String,
    pub snapshot: Option<String>,
    pub server_hash: String,
}

fn uploaded(reply_hash: &str) -> SyncReply {
    SyncReply {
        action: "uploaded".to_string(),
        snapshot: None,
        server_hash: reply_hash.to_string(),
    }
}

fn downloaded(current: &StoredSnapshot) -> SyncReply {
    SyncReply {
        action: "downloaded".to_string(),
        snapshot: Some(current.snapshot.clone()),
        server_hash: current.hash.clone(),
    }
}

fn insync(current: &StoredSnapshot) -> SyncReply {
    SyncReply {
        action: "insync".to_string(),
        snapshot: None,
        server_hash: current.hash.clone(),
    }
}

/// 协商：内容一致就无事发生，对方没改过就下发，双方都改过则点击者优先。
pub fn negotiate(
    hub: &SyncHub,
    request: &SyncRequest,
    check_code: bool,
) -> Result<SyncReply, AppError> {
    if check_code && request.code != hub.code {
        return Err(AppError::InvalidInput("同步码不正确".to_string()));
    }
    let mut guard = hub
        .state
        .lock()
        .map_err(|_| AppError::Application("同步状态暂时不可用".to_string()))?;

    let current = guard.clone();
    let reply = match current {
        None => {
            *guard = Some(StoredSnapshot {
                hash: request.content_hash.clone(),
                snapshot: request.snapshot.clone(),
                updated_at: Utc::now().to_rfc3339(),
            });
            hub.persist(&*guard);
            uploaded(&request.content_hash)
        }
        Some(current) if current.hash == request.content_hash => insync(&current),
        Some(current) if request.base_hash.as_deref() == Some(current.hash.as_str()) => {
            downloaded(&current)
        }
        Some(current) if request.base_hash.is_none() && request.is_empty => downloaded(&current),
        Some(_) => {
            *guard = Some(StoredSnapshot {
                hash: request.content_hash.clone(),
                snapshot: request.snapshot.clone(),
                updated_at: Utc::now().to_rfc3339(),
            });
            hub.persist(&*guard);
            uploaded(&request.content_hash)
        }
    };
    Ok(reply)
}

#[cfg(not(target_os = "android"))]
pub fn spawn_server(hub: Arc<SyncHub>) {
    std::thread::spawn(move || {
        let Ok(listener) = std::net::TcpListener::bind(("0.0.0.0", SYNC_TCP_PORT)) else {
            return;
        };
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let hub = Arc::clone(&hub);
            std::thread::spawn(move || {
                let _ = handle_connection(stream, &hub);
            });
        }
    });
}

#[cfg(not(target_os = "android"))]
fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

#[cfg(not(target_os = "android"))]
fn write_response(
    stream: &mut std::net::TcpStream,
    status: &str,
    body: &[u8],
) -> std::io::Result<()> {
    use std::io::Write;
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

/// 极简 HTTP/1.1：只认 POST /sync/negotiate，其余一律 404，IO 错误静默收场
#[cfg(not(target_os = "android"))]
fn handle_connection(mut stream: std::net::TcpStream, hub: &SyncHub) -> std::io::Result<()> {
    use std::io::Read;

    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;

    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            return Ok(());
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = find_header_end(&buffer) {
            break position;
        }
        if buffer.len() > 64 * 1024 {
            return Ok(());
        }
    };

    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts.next().unwrap_or_default();

    let mut content_length = 0usize;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("content-length") {
            content_length = value.trim().parse().unwrap_or(0);
        }
    }
    if content_length > 16 * 1024 * 1024 {
        let body = "{\"error\":\"同步数据过大\"}".as_bytes();
        write_response(&mut stream, "413 Payload Too Large", body)?;
        return Ok(());
    }

    let mut body = buffer[header_end + 4..].to_vec();
    while body.len() < content_length {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
    }

    if method != "POST" || path != "/sync/negotiate" {
        write_response(&mut stream, "404 Not Found", b"{\"error\":\"not found\"}")?;
        return Ok(());
    }

    let Ok(request) = serde_json::from_slice::<SyncRequest>(&body) else {
        let message = "{\"error\":\"同步数据格式不正确\"}".as_bytes();
        write_response(&mut stream, "400 Bad Request", message)?;
        return Ok(());
    };

    match negotiate(hub, &request, true) {
        Ok(reply) => {
            let text = serde_json::to_string(&reply).unwrap_or_else(|_| "{}".to_string());
            write_response(&mut stream, "200 OK", text.as_bytes())?;
        }
        Err(error) => {
            let payload = serde_json::json!({ "error": error.to_string() }).to_string();
            write_response(&mut stream, "403 Forbidden", payload.as_bytes())?;
        }
    }
    let _ = stream.shutdown(std::net::Shutdown::Both);
    Ok(())
}

/// 每 1.5 秒广播一次，让同一 Wi-Fi 下的手机能发现电脑
#[cfg(not(target_os = "android"))]
pub fn spawn_beacon() {
    std::thread::spawn(|| loop {
        if let Ok(socket) = UdpSocket::bind(("0.0.0.0", 0)) {
            if socket.set_broadcast(true).is_ok() {
                let payload = format!("{BEACON_PREFIX}{SYNC_TCP_PORT}");
                let _ = socket.send_to(payload.as_bytes(), ("255.255.255.255", SYNC_UDP_PORT));
            }
        }
        std::thread::sleep(Duration::from_millis(1500));
    });
}

/// 手机端：监听广播，3 秒内没收到就当没找到电脑
pub fn discover_host() -> Result<(String, u16), AppError> {
    let not_found = || AppError::InvalidInput("未找到电脑端，请确认手机和电脑连接同一 Wi-Fi".to_string());
    let socket = UdpSocket::bind(("0.0.0.0", SYNC_UDP_PORT)).map_err(|_| not_found())?;
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| not_found())?;

    let mut buffer = [0u8; 128];
    loop {
        match socket.recv_from(&mut buffer) {
            Ok((size, sender)) => {
                let payload = String::from_utf8_lossy(&buffer[..size]);
                if let Some(rest) = payload.strip_prefix(BEACON_PREFIX) {
                    if let Ok(port) = rest.trim().parse::<u16>() {
                        return Ok((sender.ip().to_string(), port));
                    }
                }
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock
                    || error.kind() == std::io::ErrorKind::TimedOut =>
            {
                return Err(not_found());
            }
            Err(_) => return Err(not_found()),
        }
    }
}

/// 手机端发起同步：403 把服务端的错误文案透出来（例如同步码不正确）
pub async fn push_remote_async(
    host: String,
    port: u16,
    request: SyncRequest,
) -> Result<SyncReply, AppError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| AppError::AiNetwork(format!("无法连接电脑端：{error}")))?;
    let response = client
        .post(format!("http://{host}:{port}/sync/negotiate"))
        .json(&request)
        .send()
        .await
        .map_err(|error| AppError::AiNetwork(format!("无法连接电脑端：{error}")))?;

    let status = response.status();
    if status.as_u16() == 403 {
        let text = response.text().await.unwrap_or_default();
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| {
                value
                    .get("error")
                    .and_then(|item| item.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "同步码不正确".to_string());
        return Err(AppError::InvalidInput(message));
    }
    if !status.is_success() {
        return Err(AppError::Application(format!("同步失败：HTTP {status}")));
    }
    response
        .json::<SyncReply>()
        .await
        .map_err(|error| AppError::Application(format!("同步失败：{error}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub(dir_name: &str) -> SyncHub {
        let dir = std::env::temp_dir().join(format!("zhimai-sync-{dir_name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        SyncHub::with_path("123456".to_string(), dir.join(HUB_FILE_NAME))
    }

    fn request(content_hash: &str, base_hash: Option<&str>, is_empty: bool) -> SyncRequest {
        SyncRequest {
            code: "123456".to_string(),
            device: "mobile".to_string(),
            content_hash: content_hash.to_string(),
            base_hash: base_hash.map(str::to_string),
            is_empty,
            snapshot: format!("snapshot-{content_hash}"),
        }
    }

    #[test]
    fn first_request_uploads_and_second_returns_insync() {
        let hub = hub("first");
        let reply = negotiate(&hub, &request("h1", None, false), true).expect("首次上传");
        assert_eq!(reply.action, "uploaded");
        assert_eq!(reply.server_hash, "h1");

        let again = negotiate(&hub, &request("h1", None, false), true).expect("再次同步");
        assert_eq!(again.action, "insync");
    }

    #[test]
    fn client_behind_server_downloads() {
        let hub = hub("behind");
        negotiate(&hub, &request("h1", None, false), true).expect("上传基线");
        let reply = negotiate(&hub, &request("h2", Some("h1"), false), true).expect("拉取");
        assert_eq!(reply.action, "downloaded");
        assert_eq!(reply.snapshot.as_deref(), Some("snapshot-h1"));
        assert_eq!(reply.server_hash, "h1");
    }

    #[test]
    fn empty_new_client_downloads() {
        let hub = hub("empty");
        negotiate(&hub, &request("h1", None, false), true).expect("上传基线");
        let reply = negotiate(&hub, &request("h-empty", None, true), true).expect("新设备拉取");
        assert_eq!(reply.action, "downloaded");
        assert_eq!(reply.snapshot.as_deref(), Some("snapshot-h1"));
    }

    #[test]
    fn local_change_overwrites_server() {
        let hub = hub("overwrite");
        negotiate(&hub, &request("h1", None, false), true).expect("上传基线");
        let reply = negotiate(&hub, &request("h2", Some("h9"), false), true).expect("覆盖");
        assert_eq!(reply.action, "uploaded");
        assert_eq!(reply.server_hash, "h2");
        let stored = hub.state.lock().expect("读取状态").clone().expect("有快照");
        assert_eq!(stored.hash, "h2");
    }

    #[test]
    fn wrong_code_is_rejected() {
        let hub = hub("code");
        let mut bad = request("h1", None, false);
        bad.code = "000000".to_string();
        assert!(negotiate(&hub, &bad, true).is_err());
        // 电脑本机调用不校验同步码
        assert!(negotiate(&hub, &bad, false).is_ok());
    }
}
