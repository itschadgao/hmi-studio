use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Deserialize, Serialize)]
pub struct McpConfig {
    pub command: String,
    pub args: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceReady {
    pub origin: String,
    pub renderer_token: String,
    pub mcp_config: McpConfig,
}

pub struct LocalService(Child);

impl LocalService {
    // A broken stdin pipe alone must never authorize an unattended installation.
    pub fn confirm_exit(&mut self) {
        if let Some(input) = self.0.stdin.as_mut() {
            let _ = input.write_all(b"approved-exit\n");
        }
    }

    pub fn start(root: &Path, data: &Path, port: u16) -> Result<(Self, ServiceReady), String> {
        fs::create_dir_all(data).map_err(|error| error.to_string())?;
        let log_path = data.join("tauri-service.log");
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|error| error.to_string())?;
        let node = std::env::var_os("HMI_STUDIO_NODE").unwrap_or_else(|| "node.exe".into());
        let node_service = root.join("app/desktop/local-service.cjs");
        let mut child = Self(
            Command::new(node)
                .arg(node_service)
                .arg(data)
                .arg(port.to_string())
                .current_dir(root)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::from(log))
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .spawn()
                .map_err(|error| format!("无法启动本机 HMI 服务（{error}）"))?,
        );
        let stdout = child.0.stdout.take().expect("service stdout is piped");
        let (send, receive) = mpsc::channel();
        thread::spawn(move || {
            let mut line = String::new();
            let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
            let _ = send.send(result);
        });
        let ready = receive
            .recv_timeout(Duration::from_secs(50))
            .ok()
            .and_then(Result::ok)
            .and_then(|line| serde_json::from_str::<ServiceReady>(&line).ok())
            .filter(|message| {
                message.origin == format!("http://127.0.0.1:{port}")
                    && message.renderer_token.len() == 64
                    && message
                        .renderer_token
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit())
            })
            .ok_or_else(|| format!("本机 HMI 服务未就绪，请查看 {}", log_path.display()))?;
        Ok((child, ready))
    }
}

impl Drop for LocalService {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(35);
        while Instant::now() < deadline {
            match self.0.try_wait() {
                Ok(Some(_)) => return,
                Err(_) => break,
                Ok(None) => thread::sleep(Duration::from_millis(80)),
            }
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
