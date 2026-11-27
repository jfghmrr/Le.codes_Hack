use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::StatusCode,
    routing::{get, post},
};
use reqwest::multipart::{Form, Part};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Semaphore};
use uuid::Uuid;

const FILE_LIMIT: usize = 8 * 1024 * 1024;
const RESULT_TTL: Duration = Duration::from_secs(600);

#[derive(Clone)]
struct ScanState {
    client: reqwest::Client,
    worker: String,
    jobs: Arc<Mutex<HashMap<Uuid, (Instant, Value)>>>,
    slots: Arc<Semaphore>,
}

pub fn routes(worker: String) -> Result<Router, reqwest::Error> {
    let state = ScanState {
        worker,
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .build()?,
        jobs: Arc::default(),
        slots: Arc::new(Semaphore::new(1)),
    };
    Ok(Router::new()
        .route(
            "/api/v1/scans",
            post(submit).layer(DefaultBodyLimit::max(3 * FILE_LIMIT + 8192)),
        )
        .route("/api/v1/scans/{id}", get(status))
        .with_state(state))
}

async fn submit(
    State(state): State<ScanState>,
    mut files: Multipart,
) -> Result<(StatusCode, Json<Value>), StatusCode> {
    let slot = state
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let mut form = Form::new();
    let mut count = 0;
    while let Some(mut field) = files
        .next_field()
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?
    {
        if field.name() != Some("photos") || count == 3 {
            return Err(StatusCode::BAD_REQUEST);
        }
        let mut file = Vec::new();
        while let Some(bytes) = field.chunk().await.map_err(|_| StatusCode::BAD_REQUEST)? {
            if file.len() + bytes.len() > FILE_LIMIT {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            file.extend_from_slice(&bytes);
        }
        let supported = file.starts_with(&[0xff, 0xd8, 0xff])
            || file.starts_with(b"\x89PNG\r\n\x1a\n")
            || (file.starts_with(b"RIFF") && file.get(8..12) == Some(b"WEBP"));
        if !supported {
            return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
        count += 1;
        form = form.part(
            "photos",
            Part::bytes(file).file_name(format!("photo-{count}")),
        );
    }
    if count == 0 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let id = Uuid::new_v4();
    {
        let mut jobs = state.jobs.lock().await;
        jobs.retain(|_, (created, _)| created.elapsed() < RESULT_TTL);
        if jobs.len() >= 128 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        jobs.insert(id, (Instant::now(), json!({"status": "processing"})));
    }
    tokio::spawn(async move {
        let _slot = slot;
        let outcome = state
            .client
            .post(format!("{}/infer", state.worker.trim_end_matches('/')))
            .multipart(form)
            .send()
            .await;
        let result = match outcome {
            Ok(response) if response.status().is_success() => {
                match response.json::<Value>().await {
                    Ok(data) => json!({"status": "ready", "result": data}),
                    Err(_) => json!({"status": "failed", "reason": "invalid_worker_response"}),
                }
            }
            Ok(response) if response.status().is_client_error() => {
                json!({"status": "failed", "reason": "image_rejected"})
            }
            _ => json!({"status": "failed", "reason": "recognition_unavailable"}),
        };
        if let Some((_, value)) = state.jobs.lock().await.get_mut(&id) {
            *value = result;
        }
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"job_id": id.to_string()})),
    ))
}

async fn status(
    State(state): State<ScanState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StatusCode> {
    let id = Uuid::parse_str(&id).map_err(|_| StatusCode::NOT_FOUND)?;
    let mut jobs = state.jobs.lock().await;
    jobs.retain(|_, (created, _)| created.elapsed() < RESULT_TTL);
    jobs.get(&id)
        .map(|(_, value)| Json(value.clone()))
        .ok_or(StatusCode::NOT_FOUND)
}
