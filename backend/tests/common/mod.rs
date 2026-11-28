//! Harness for the integration tests: the real router and job runner on a
//! private PostgreSQL schema and data directory, talking to a fake CV worker
//! in the same process. Runs only when `MOVELOGIC_TEST_DATABASE_URL` is set.

#![allow(dead_code)]

use axum::{
    Json, Router,
    extract::{Multipart, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use image::{RgbImage, codecs::jpeg::JpegEncoder};
use movelogic_backend::{
    App, ProposalVersion as Version,
    auth::{AUDIENCE, Claims, TokenKey},
    clock::unix_now,
    config::{Config, VisionConfig, WorkerConfig},
};
use reqwest::multipart::{Form, Part};
use serde_json::{Value, json};
use sqlx::{
    Connection, PgConnection,
    postgres::{PgConnectOptions, PgPool},
};
use std::{
    collections::VecDeque,
    path::PathBuf,
    str::FromStr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::watch,
    task::JoinHandle,
};
use uuid::Uuid;

pub const SECRET: &[u8] = b"integration-secret-integration-secret";
pub const WORKER_KEY: &str = "integration-worker-key";

pub fn golden_proposal() -> Value {
    fixture("scene-proposal.valid.json")
}

/// The golden SceneProposal v3 (extended categories).
pub fn golden_proposal_v3() -> Value {
    fixture("scene-proposal-v3.valid.json")
}

fn fixture(name: &str) -> Value {
    let path = format!(
        "{}/../contracts/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    serde_json::from_str(&std::fs::read_to_string(&path).expect("contract fixture")).unwrap()
}

/// A JPEG whose content depends on `seed`.
pub fn jpeg(seed: u8) -> Vec<u8> {
    let image = RgbImage::from_fn(320, 240, |x, y| {
        image::Rgb([seed, (x % 256) as u8, (y % 256) as u8])
    });
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, 85)
        .encode_image(&image)
        .unwrap();
    bytes
}

// ---- fake CV worker ------------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct Call {
    pub key: Option<String>,
    /// `x-movelogic-proposal-version`, when sent.
    pub proposal_version: Option<String>,
    pub job: Value,
    /// File names and byte lengths of the `frame` parts, in order.
    pub frames: Vec<(String, usize)>,
}

#[derive(Clone, Default)]
pub struct FakeVision {
    script: Arc<Mutex<VecDeque<(Duration, u16, Value)>>>,
    calls: Arc<Mutex<Vec<Call>>>,
    /// `/health` status; `None` means "ready".
    health: Arc<Mutex<Option<&'static str>>>,
}

impl FakeVision {
    /// What `/health` reports from now on ("ready", "loading", "failed").
    pub fn set_health(&self, status: &'static str) {
        *self.health.lock().unwrap() = Some(status);
    }

    /// Answers the next reconstruction with `status` and `body` instead of
    /// the golden proposal.
    pub fn then(&self, status: u16, body: Value) {
        self.then_after(Duration::ZERO, status, body);
    }

    /// Like [`FakeVision::then`], after working for `delay`.
    pub fn then_after(&self, delay: Duration, status: u16, body: Value) {
        self.script.lock().unwrap().push_back((delay, status, body));
    }

    pub fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    async fn serve(self) -> String {
        let router = Router::new()
            .route(
                "/health",
                get(|State(fake): State<FakeVision>| async move {
                    let status = fake.health.lock().unwrap().unwrap_or("ready");
                    Json(json!({"status": status}))
                }),
            )
            .route("/v2/reconstruct", post(reconstruct))
            .route("/v2/progress/{job_id}", get(progress))
            .with_state(self);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        origin
    }
}

async fn reconstruct(
    State(fake): State<FakeVision>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Response {
    let key = headers
        .get("x-movelogic-worker-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let proposal_version = headers
        .get("x-movelogic-proposal-version")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let mut job = Value::Null;
    let mut frames = Vec::new();
    while let Some(field) = multipart.next_field().await.unwrap() {
        let name = field.name().unwrap_or_default().to_owned();
        let file_name = field.file_name().map(str::to_owned);
        let bytes = field.bytes().await.unwrap();
        if name == "job" {
            assert!(file_name.is_none(), "the job part must be a plain field");
            job = serde_json::from_slice(&bytes).unwrap();
        } else {
            assert_eq!(name, "frame");
            frames.push((file_name.unwrap_or_default(), bytes.len()));
        }
    }
    fake.calls.lock().unwrap().push(Call {
        key,
        proposal_version,
        job,
        frames,
    });
    let scripted = fake.script.lock().unwrap().pop_front();
    match scripted {
        Some((delay, status, body)) => {
            tokio::time::sleep(delay).await;
            (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
        }
        None => Json(golden_proposal()).into_response(),
    }
}

async fn progress(Path(_job_id): Path<String>, headers: HeaderMap) -> Response {
    if headers.get("x-movelogic-worker-key").map(|v| v.as_bytes()) != Some(WORKER_KEY.as_bytes()) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({"stage": "depth"})).into_response()
}

/// A worker whose `/health` says ready but which closes the connection of
/// every other request before answering, like a worker process killed in the
/// middle of a job or a tunnel whose far side went away. Counts the
/// reconstructions it dropped.
#[derive(Clone, Default)]
pub struct DyingVision {
    dropped: Arc<AtomicUsize>,
}

impl DyingVision {
    pub fn dropped(&self) -> usize {
        self.dropped.load(Ordering::SeqCst)
    }

    async fn serve(self) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let dropped = self.dropped.clone();
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut buf = [0_u8; 4096];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut buf).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => head.extend_from_slice(&buf[..n]),
                        }
                    }
                    if head.starts_with(b"GET /health ") {
                        let body = r#"{"status":"ready"}"#;
                        let answer = format!(
                            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = socket.write_all(answer.as_bytes()).await;
                    } else if head.starts_with(b"POST /v2/reconstruct ") {
                        dropped.fetch_add(1, Ordering::SeqCst);
                    }
                    // Anything else, and every reconstruction, is closed without an answer.
                });
            }
        });
        origin
    }
}

// ---- harness -------------------------------------------------------------------------------------

pub struct Harness {
    pub base: String,
    pub http: reqwest::Client,
    pub vision: FakeVision,
    /// The fallback worker, when the harness was started with one.
    pub fallback: Option<FakeVision>,
    pub data_dir: tempfile::TempDir,
    app: App,
    key: TokenKey,
    schema: String,
    admin: PgConnectOptions,
    stop: watch::Sender<bool>,
    workers: Vec<JoinHandle<()>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Workers {
    On,
    Off,
}

impl Harness {
    /// `None` when no test database is configured.
    pub async fn start(workers: Workers) -> Option<Self> {
        Self::start_with_origins(workers, vec![]).await
    }

    pub async fn start_with_origins(
        workers: Workers,
        cors_origins: Vec<reqwest::header::HeaderValue>,
    ) -> Option<Self> {
        Self::start_with(workers, cors_origins, Version::V2).await
    }

    /// With `proposal_version` asked of the CV worker
    /// (`MOVELOGIC_CV_PROPOSAL_VERSION`).
    pub async fn start_with(
        workers: Workers,
        cors_origins: Vec<reqwest::header::HeaderValue>,
        proposal_version: Version,
    ) -> Option<Self> {
        Self::start_full(workers, cors_origins, proposal_version, false, None).await
    }

    /// With a second fake worker as `MOVELOGIC_VISION_FALLBACK_ORIGIN`.
    pub async fn start_with_fallback(workers: Workers) -> Option<Self> {
        Self::start_full(workers, vec![], Version::V2, true, None).await
    }

    /// The primary worker is a [`DyingVision`]; the fallback, a fake worker.
    pub async fn start_with_dying_primary() -> Option<(Self, DyingVision)> {
        let dying = DyingVision::default();
        let origin = dying.clone().serve().await;
        let harness =
            Self::start_full(Workers::On, vec![], Version::V2, true, Some(origin)).await?;
        Some((harness, dying))
    }

    async fn start_full(
        workers: Workers,
        cors_origins: Vec<reqwest::header::HeaderValue>,
        proposal_version: Version,
        with_fallback: bool,
        primary_origin: Option<String>,
    ) -> Option<Self> {
        let Some(url) = std::env::var("MOVELOGIC_TEST_DATABASE_URL")
            .ok()
            .filter(|url| !url.is_empty())
        else {
            eprintln!("MOVELOGIC_TEST_DATABASE_URL is not set: skipping integration test");
            return None;
        };
        let admin = PgConnectOptions::from_str(&url).expect("MOVELOGIC_TEST_DATABASE_URL");
        let schema = format!("ml_it_{}", Uuid::new_v4().simple());
        let mut connection = PgConnection::connect_with(&admin)
            .await
            .expect("test database");
        sqlx::query(&format!("CREATE SCHEMA {schema}"))
            .execute(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();

        let vision = FakeVision::default();
        let origin = match primary_origin {
            Some(origin) => origin,
            None => vision.clone().serve().await,
        };
        let fallback = with_fallback.then(FakeVision::default);
        let fallback_origin = match &fallback {
            Some(fake) => Some(fake.clone().serve().await),
            None => None,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let data_dir = tempfile::tempdir().unwrap();
        let config = Config {
            listen: listener.local_addr().unwrap(),
            database: admin.clone().options([("search_path", schema.as_str())]),
            api_secret: SECRET.to_vec(),
            data_dir: data_dir.path().to_path_buf(),
            public_url: base.clone(),
            cors_origins,
            vision: VisionConfig {
                origin,
                worker_key: WORKER_KEY.into(),
                timeout_base: Duration::from_secs(10),
                timeout_per_frame: Duration::from_secs(1),
                progress_interval: Duration::from_millis(50),
                proposal_version,
                fallback_origin,
            },
            worker: WorkerConfig {
                concurrency: 1,
                lease: Duration::from_secs(2),
                heartbeat: Duration::from_millis(200),
                idle_poll: Duration::from_millis(50),
                retry_backoff: Duration::from_millis(100),
                gc_interval: Duration::from_secs(3600),
            },
        };
        let app = App::new(&config).await.expect("app starts");
        let router = app.router();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let (stop, stopped) = watch::channel(false);
        let mut harness = Self {
            base,
            http: reqwest::Client::new(),
            vision,
            fallback,
            data_dir,
            app,
            key: TokenKey::new(SECRET),
            schema,
            admin,
            stop,
            workers: Vec::new(),
        };
        if workers == Workers::On {
            harness.start_workers();
        }
        let _ = stopped;
        Some(harness)
    }

    pub fn start_workers(&mut self) {
        self.workers = self.app.spawn_workers(self.stop.subscribe());
    }

    /// The runner and the retention sweep, which runs once at start.
    pub fn start_background(&mut self) {
        self.workers = self.app.spawn_background(self.stop.subscribe());
    }

    pub fn pool(&self) -> &PgPool {
        self.app.pool()
    }

    /// Stops the runner and drops the schema.
    pub async fn finish(self) {
        let _ = self.stop.send(true);
        for worker in self.workers {
            let _ = tokio::time::timeout(Duration::from_secs(5), worker).await;
        }
        self.app.pool().close().await;
        let mut connection = PgConnection::connect_with(&self.admin).await.unwrap();
        sqlx::query(&format!("DROP SCHEMA {} CASCADE", self.schema))
            .execute(&mut connection)
            .await
            .unwrap();
    }

    pub fn token(&self, sid: &str, uid: Option<&str>) -> String {
        let now = unix_now();
        self.key.mint(&Claims {
            v: 1,
            aud: AUDIENCE.into(),
            sid: sid.into(),
            uid: uid.map(str::to_owned),
            iat: now,
            exp: now + 900,
        })
    }

    pub fn scan_dir(&self, scan_id: &str) -> PathBuf {
        self.data_dir.path().join("scans").join(scan_id)
    }

    pub async fn submit(
        &self,
        token: &str,
        capture: &Value,
        frames: &[(&str, Vec<u8>)],
    ) -> (StatusCode, Value) {
        self.submit_at("/api/v2/scans", token, capture, frames)
            .await
    }

    /// [`Harness::submit`] to `path`, which may carry a query string.
    pub async fn submit_at(
        &self,
        path: &str,
        token: &str,
        capture: &Value,
        frames: &[(&str, Vec<u8>)],
    ) -> (StatusCode, Value) {
        let mut form = Form::new().part(
            "capture",
            Part::bytes(capture.to_string().into_bytes())
                .file_name("capture.json")
                .mime_str("application/octet-stream")
                .unwrap(),
        );
        for (frame_id, bytes) in frames {
            form = form.part(
                "frame",
                Part::bytes(bytes.clone())
                    .file_name(frame_id.to_string())
                    .mime_str("application/octet-stream")
                    .unwrap(),
            );
        }
        let response = self
            .http
            .post(format!("{}{path}", self.base))
            .bearer_auth(token)
            .multipart(form)
            .send()
            .await
            .unwrap();
        let status = StatusCode::from_u16(response.status().as_u16()).unwrap();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    pub async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        token: Option<&str>,
    ) -> (StatusCode, Value) {
        let mut request = self.http.request(method, format!("{}{path}", self.base));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.unwrap();
        let status = StatusCode::from_u16(response.status().as_u16()).unwrap();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// Polls until the scan ends.
    pub async fn wait(&self, token: &str, scan_id: &str) -> Value {
        for _ in 0..400 {
            let (status, body) = self
                .call(
                    reqwest::Method::GET,
                    &format!("/api/v2/scans/{scan_id}"),
                    Some(token),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{body}");
            if ["ready", "failed", "cancelled"].contains(&body["state"].as_str().unwrap()) {
                return body;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("scan {scan_id} did not end");
    }

    pub async fn attempts(&self, scan_id: &str) -> i16 {
        let (attempts,): (i16,) =
            sqlx::query_as("SELECT attempts FROM scan_jobs WHERE id = $1::uuid")
                .bind(scan_id)
                .fetch_one(self.pool())
                .await
                .unwrap();
        attempts
    }
}

/// A capture for `frames` = (frame_id, order, bytes).
pub fn capture(request_id: Uuid, frames: &[(&str, u32, &[u8])]) -> Value {
    json!({
        "schema_version": 2,
        "request_id": request_id.to_string(),
        "frames": frames.iter().map(|(id, order, bytes)| json!({
            "frame_id": id, "order": order, "source": "camera", "byte_size": bytes.len()
        })).collect::<Vec<_>>(),
        "room_hint": {"width_m": 4.6}
    })
}

/// A fresh two-photo upload, matching the golden proposal's frames.
pub fn pair(seed: u8) -> (Value, Vec<(&'static str, Vec<u8>)>) {
    let (f0, f1) = (jpeg(seed), jpeg(seed.wrapping_add(100)));
    let body = capture(Uuid::new_v4(), &[("f0", 0, &f0), ("f1", 1, &f1)]);
    (body, vec![("f0", f0), ("f1", f1)])
}

/// Waits until a scan directory is gone or has no `frames/` left.
pub async fn eventually(check: impl Fn() -> bool) -> bool {
    for _ in 0..100 {
        if check() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    check()
}
