//! Tutor-repo HTTP GET for the desktop shell (format 2): resolves and validates the host once, pins all validated
//! addresses in reqwest (no second DNS lookup), refuses redirects and proxies, requires https, and streams the body
//! under a byte cap. Errors carry a prefix the frontend maps to a TutorRepoError kind: `unsupported:`/`blocked:`
//! (unsupported), `resolve:`/`network:` (network), `status:<code>` (HTTP status), `tooLarge:` (over the cap).
use std::time::Duration;

use tauri_plugin_http::reqwest::{redirect::Policy, Client};

use crate::netcheck;

const TOO_LARGE: &str = "tooLarge:";
const NETWORK: &str = "network:";
const STATUS: &str = "status:";

/// GET `url` only if its host resolves to public addresses; connect to the checked addresses directly (no proxy, no
/// redirects) and return at most `max_bytes` of body as raw bytes (Tauri `ArrayBuffer` on the JS side).
#[tauri::command]
pub async fn repo_http_get(url: String, max_bytes: usize) -> Result<tauri::ipc::Response, String> {
    let target = netcheck::public_target(&url).await?;
    if target.addrs.is_empty() {
        return Err(format!("{}host resolved to no address", netcheck::ERR_RESOLVE));
    }
    let client = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .resolve_to_addrs(&target.host, &target.addrs)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("{NETWORK}{e}"))?;
    let mut response = client.get(&url).send().await.map_err(|e| format!("{NETWORK}{e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("{STATUS}{}", status.as_u16()));
    }
    if response.content_length().is_some_and(|n| n > max_bytes as u64) {
        return Err(format!("{TOO_LARGE}content-length"));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("{NETWORK}{e}"))? {
        if body.len() + chunk.len() > max_bytes {
            return Err(format!("{TOO_LARGE}body"));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(tauri::ipc::Response::new(body))
}
