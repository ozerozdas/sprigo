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
/// Absolute server-side ceiling; keep equal to `TUTOR_PACKAGE_MAX` (4 MB) in `src/tutorArt.ts`.
pub const MAX_REPO_BYTES: usize = 4 * 1024 * 1024;

/// Clamp the requested body cap to `1..=MAX_REPO_BYTES`; a zero cap is rejected before any lookup or request.
fn effective_limit(max_bytes: usize) -> Result<usize, String> {
    if max_bytes == 0 {
        return Err(format!("{TOO_LARGE}zero-limit"));
    }
    Ok(max_bytes.min(MAX_REPO_BYTES))
}

/// A declared `Content-Length` must fit the limit; a missing header is left to the streamed-body check.
fn content_length_fits(content_length: Option<u64>, limit: usize) -> Result<(), String> {
    match content_length {
        Some(n) if n > limit as u64 => Err(format!("{TOO_LARGE}content-length")),
        _ => Ok(()),
    }
}

/// The next streamed chunk must keep the total within the limit (inclusive).
fn add_chunk(current: usize, incoming: usize, limit: usize) -> Result<usize, String> {
    let next = current.checked_add(incoming).ok_or_else(|| format!("{TOO_LARGE}body"))?;
    if next > limit {
        return Err(format!("{TOO_LARGE}body"));
    }
    Ok(next)
}

/// GET `url` only if its host resolves to public addresses; connect to the checked addresses directly (no proxy, no
/// redirects) and return at most the clamped `max_bytes` of body as raw bytes (Tauri `ArrayBuffer` on the JS side).
#[tauri::command]
pub async fn repo_http_get(url: String, max_bytes: usize) -> Result<tauri::ipc::Response, String> {
    let limit = effective_limit(max_bytes)?;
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
    content_length_fits(response.content_length(), limit)?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| format!("{NETWORK}{e}"))? {
        let next = add_chunk(body.len(), chunk.len(), limit)?;
        body.extend_from_slice(&chunk);
        debug_assert_eq!(body.len(), next);
    }
    Ok(tauri::ipc::Response::new(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_limits_are_clamped_to_the_package_ceiling_and_zero_is_rejected() {
        assert_eq!(effective_limit(1).unwrap(), 1);
        assert_eq!(effective_limit(MAX_REPO_BYTES).unwrap(), MAX_REPO_BYTES);
        assert_eq!(effective_limit(MAX_REPO_BYTES + 1).unwrap(), MAX_REPO_BYTES);
        assert_eq!(effective_limit(usize::MAX).unwrap(), MAX_REPO_BYTES);
        assert!(effective_limit(0).unwrap_err().starts_with(TOO_LARGE));
    }

    #[test]
    fn content_length_fits_the_limit_inclusively_and_absent_is_allowed() {
        assert!(content_length_fits(None, 10).is_ok());
        assert!(content_length_fits(Some(0), 10).is_ok());
        assert!(content_length_fits(Some(9), 10).is_ok());
        assert!(content_length_fits(Some(10), 10).is_ok());
        assert!(content_length_fits(Some(11), 10).unwrap_err().starts_with(TOO_LARGE));
    }

    #[test]
    fn streamed_chunks_stop_at_the_limit_inclusively() {
        assert_eq!(add_chunk(0, 0, 10).unwrap(), 0);
        assert_eq!(add_chunk(0, 10, 10).unwrap(), 10);
        assert_eq!(add_chunk(9, 1, 10).unwrap(), 10);
        assert_eq!(add_chunk(5, 6, 10).unwrap_err(), "tooLarge:body");
        assert_eq!(add_chunk(usize::MAX, 1, 10).unwrap_err(), "tooLarge:body");
    }
}
