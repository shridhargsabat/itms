//! Shared OpenCode Go chat-completions client.
//!
//! Used by the AI writing assistant (`routes/ai.rs`). The invoice-parsing
//! call sites in `routes/invoice.rs` keep their own bespoke requests (image
//! OCR envelope, JSON-extraction retry) — migrating them here would change
//! behaviour, so they are deliberately left alone.
//!
//! Privacy invariant: this module NEVER logs prompt or completion text.
//! Callers pass text in; only outcomes (status class, model, lengths) are
//! ever observable outside the return value.

use std::time::Duration;

use serde_json::{json, Value};

/// Default OpenCode Go chat-completions endpoint.
pub const DEFAULT_ENDPOINT: &str = "https://opencode.ai/zen/go/v1/chat/completions";
/// Default model when `LLM_MODEL` is unset/blank.
pub const DEFAULT_MODEL: &str = "mimo-v2.5";
/// Per-request timeout for a single provider call.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
/// Bounded retries for transport-level failures (never for HTTP 4xx/5xx
/// responses, which are provider answers, not transport failures).
const MAX_TRANSPORT_RETRIES: u32 = 2;
/// Cloudflare in front of OpenCode Go blocks non-browser UAs (see invoice.rs).
const USER_AGENT: &str = "Mozilla/5.0 (ITMS-Backend/1.0) itms-ai-assist";

/// Runtime knobs for one provider call. Built from the environment by
/// [`LlmConfig::from_env`]; tests construct it directly to point at a local
/// mock server with a short timeout.
#[derive(Debug, Clone)]
pub struct LlmConfig {
    pub endpoint: String,
    pub model: String,
    pub timeout: Duration,
    pub max_retries: u32,
}

impl LlmConfig {
    pub fn from_env() -> Self {
        Self {
            endpoint: endpoint(),
            model: model(),
            timeout: DEFAULT_TIMEOUT,
            max_retries: MAX_TRANSPORT_RETRIES,
        }
    }
}

/// Provider endpoint: `LLM_ENDPOINT` override (test seam / self-hosted
/// gateway), else the OpenCode Go default. Blank counts as unset.
pub fn endpoint() -> String {
    non_blank_env("LLM_ENDPOINT").unwrap_or_else(|| DEFAULT_ENDPOINT.to_string())
}

/// Model name: `LLM_MODEL` override, else `mimo-v2.5`. Blank counts as unset.
pub fn model() -> String {
    non_blank_env("LLM_MODEL").unwrap_or_else(|| DEFAULT_MODEL.to_string())
}

fn non_blank_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Why a provider call failed, in caller-actionable terms. Carries no
/// provider body and no prompt/completion text — safe to log and to map
/// onto a clean client-facing message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LlmError {
    /// No usable API key configured (caller maps to 503).
    NotConfigured,
    /// The provider did not answer within the configured timeout (504).
    Timeout,
    /// The provider answered with a non-success HTTP status (502). The
    /// status code is kept for logs; the body is deliberately discarded.
    ProviderStatus(u16),
    /// Transport-level failure (DNS/connect/reset) after bounded retries (502).
    Transport,
    /// The provider answered 200 but the payload had no usable completion
    /// text (502).
    InvalidResponse,
}

/// Extract `choices[0].message.content` from a chat-completions payload.
/// A string content is returned as-is; an array of parts (multimodal shape)
/// is joined over its `text` fields. Anything else yields `None`.
pub fn extract_content(payload: &Value) -> Option<String> {
    let content = payload
        .get("choices")?
        .as_array()?
        .first()?
        .get("message")?
        .get("content")?;
    if let Some(text) = content.as_str() {
        return Some(text.to_string());
    }
    let parts = content.as_array()?;
    let joined: String = parts
        .iter()
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect();
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

fn is_retryable_send_error(err: &reqwest::Error) -> bool {
    // Timeouts are not retried: the request may already be running (and
    // billable) server-side, and the caller wants a prompt 504.
    !err.is_timeout() && (err.is_connect() || err.is_request())
}

/// One chat-completions call: system + user messages in, completion text out.
///
/// Retries (bounded by `config.max_retries`) apply ONLY to transport-level
/// send failures. HTTP error statuses are returned immediately as
/// [`LlmError::ProviderStatus`] without leaking the provider body.
pub async fn chat_completion(
    config: &LlmConfig,
    api_key: &str,
    system: &str,
    user: &str,
) -> Result<String, LlmError> {
    if api_key.trim().is_empty() {
        return Err(LlmError::NotConfigured);
    }
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(config.timeout)
        .build()
        .map_err(|_| LlmError::Transport)?;

    let body = json!({
        "model": config.model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "max_tokens": 4000,
        "temperature": 0.2,
    });

    let mut attempt: u32 = 0;
    loop {
        attempt += 1;
        let send = client
            .post(&config.endpoint)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await;
        let resp = match send {
            Ok(r) => r,
            Err(e) if e.is_timeout() => return Err(LlmError::Timeout),
            Err(e) => {
                if is_retryable_send_error(&e) && attempt <= config.max_retries {
                    // Small linear backoff; never log the error detail beyond
                    // its class — reqwest messages can embed the URL only,
                    // but keep the log surface minimal by design.
                    tokio::time::sleep(Duration::from_millis(100 * attempt as u64)).await;
                    continue;
                }
                tracing::warn!(attempt, "llm provider transport failure");
                return Err(LlmError::Transport);
            }
        };

        let status = resp.status();
        if !status.is_success() {
            // Discard the provider body unread: it must never reach logs or
            // the client response.
            tracing::warn!(status = status.as_u16(), model = %config.model, "llm provider non-success status");
            return Err(LlmError::ProviderStatus(status.as_u16()));
        }
        let text = resp.text().await.map_err(|e| {
            if e.is_timeout() {
                LlmError::Timeout
            } else {
                LlmError::Transport
            }
        })?;
        let payload: Value = serde_json::from_str(&text).map_err(|_| LlmError::InvalidResponse)?;
        let content = extract_content(&payload).ok_or(LlmError::InvalidResponse)?;
        if content.trim().is_empty() {
            return Err(LlmError::InvalidResponse);
        }
        return Ok(content);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_content_string_shape() {
        let v = json!({"choices": [{"message": {"content": "hello"}}]});
        assert_eq!(extract_content(&v).as_deref(), Some("hello"));
    }

    #[test]
    fn extract_content_array_shape_joins_text_parts() {
        let v = json!({"choices": [{"message": {"content": [
            {"type": "text", "text": "a"},
            {"type": "text", "text": "b"},
            {"type": "image_url", "image_url": {"url": "x"}},
        ]}}]});
        assert_eq!(extract_content(&v).as_deref(), Some("ab"));
    }

    #[test]
    fn extract_content_missing_shapes_are_none() {
        assert_eq!(extract_content(&json!({})), None);
        assert_eq!(extract_content(&json!({"choices": []})), None);
        assert_eq!(
            extract_content(&json!({"choices": [{"message": {"content": null}}]})),
            None
        );
        assert_eq!(
            extract_content(&json!({"choices": [{"message": {}}]})),
            None
        );
    }

    #[test]
    fn default_model_and_endpoint_are_the_pinned_contract() {
        assert_eq!(DEFAULT_MODEL, "mimo-v2.5");
        assert_eq!(
            DEFAULT_ENDPOINT,
            "https://opencode.ai/zen/go/v1/chat/completions"
        );
        assert_eq!(DEFAULT_TIMEOUT, Duration::from_secs(30));
    }

    #[tokio::test]
    async fn blank_key_is_not_configured_without_network() {
        let cfg = LlmConfig {
            endpoint: "http://127.0.0.1:1/unreachable".to_string(),
            model: DEFAULT_MODEL.to_string(),
            timeout: Duration::from_millis(50),
            max_retries: 0,
        };
        assert_eq!(
            chat_completion(&cfg, "  ", "sys", "user").await,
            Err(LlmError::NotConfigured)
        );
    }
}
