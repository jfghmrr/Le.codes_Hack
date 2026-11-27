//! MoveLogic API v2: authenticated planner and durable scan jobs in front of
//! the internal CV worker. contracts/README.md is the specification.

pub mod auth;
mod capture;
pub mod clock;
pub mod config;
pub mod error;
mod media;
mod planner;
mod planner_api;
mod preview;
mod proposal;
mod schema;
mod storage;

use auth::TokenKey;
use axum::{
    Router,
    extract::FromRef,
    http::{HeaderValue, Method, header},
    response::IntoResponse,
    routing::get,
};
use config::Config;
use error::ApiError;
use std::time::Duration;
use tower_http::{
    catch_panic::CatchPanicLayer,
    cors::{AllowOrigin, CorsLayer},
};

/// What request handlers share.
#[derive(Clone)]
struct AppState {
    tokens: TokenKey,
}

impl FromRef<AppState> for TokenKey {
    fn from_ref(state: &AppState) -> Self {
        state.tokens.clone()
    }
}

/// The assembled service.
pub struct App {
    state: AppState,
    cors_origins: Vec<HeaderValue>,
}

impl App {
    pub async fn new(config: &Config) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Self {
            state: AppState {
                tokens: TokenKey::new(&config.api_secret),
            },
            cors_origins: config.cors_origins.clone(),
        })
    }

    pub fn router(&self) -> Router {
        let router = Router::new()
            .route("/health", get(|| async { "ok" }))
            .merge(planner_api::routes())
            .fallback(|| async { ApiError::not_found() })
            .method_not_allowed_fallback(|| async { ApiError::method_not_allowed() })
            .with_state(self.state.clone())
            .layer(CatchPanicLayer::custom(|_| {
                tracing::error!("request handler panicked");
                ApiError::internal("internal error").into_response()
            }));
        if self.cors_origins.is_empty() {
            return router;
        }
        router.layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(self.cors_origins.clone()))
                .allow_methods([Method::GET, Method::POST, Method::DELETE])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
                .max_age(Duration::from_secs(600)),
        )
    }
}
