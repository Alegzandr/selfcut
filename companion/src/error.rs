//! The one error shape of the Companion: what a page, an agent or a person reads.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub type Result<T, E = ApiError> = std::result::Result<T, E>;

/// `code` is for programs, `message` for a human who has to do something about it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub code: Cow<'static, str>,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
    /// HTTP status when the error leaves through the API. Never serialized.
    #[serde(skip, default = "default_status")]
    pub status: u16,
}

fn default_status() -> u16 {
    400
}

impl ApiError {
    pub fn new(code: impl Into<Cow<'static, str>>, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into(), details: None, status: 400 }
    }

    pub fn status(mut self, status: u16) -> Self {
        self.status = status;
        self
    }

    pub fn details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("not_found", message).status(404)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message).status(500)
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for ApiError {}
