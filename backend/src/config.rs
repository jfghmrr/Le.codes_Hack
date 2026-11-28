//! Settings read once at start-up. The server refuses to start on anything
//! missing or unsafe rather than running half-configured.

use crate::schema::proposal::Version;
use axum::http::HeaderValue;
use sqlx::postgres::PgConnectOptions;
use std::{fmt, net::SocketAddr, path::PathBuf, str::FromStr, time::Duration};

pub const MIN_SECRET_LEN: usize = 32;
pub const MIN_WORKER_KEY_LEN: usize = 16;
const MAX_PUBLIC_URL_LEN: usize = 256;

pub struct Config {
    pub listen: SocketAddr,
    pub database: PgConnectOptions,
    /// `MOVELOGIC_API_SECRET`: signs API tokens and, through a derived key,
    /// preview URLs.
    pub api_secret: Vec<u8>,
    pub data_dir: PathBuf,
    /// Base of the signed preview URLs, without a trailing slash.
    pub public_url: String,
    pub cors_origins: Vec<HeaderValue>,
    pub vision: VisionConfig,
    pub worker: WorkerConfig,
}

/// The internal Python CV worker.
#[derive(Clone)]
pub struct VisionConfig {
    pub origin: String,
    pub worker_key: String,
    pub timeout_base: Duration,
    pub timeout_per_frame: Duration,
    pub progress_interval: Duration,
    /// `MOVELOGIC_CV_PROPOSAL_VERSION` (2 by default): the SceneProposal
    /// version asked of the worker. 3 lets it answer with extended
    /// categories, stored as they are and down-converted for v2 clients.
    pub proposal_version: Version,
    /// `MOVELOGIC_VISION_FALLBACK_ORIGIN` (unset by default): a second
    /// worker, typically the CPU one, used for an attempt when it reports
    /// `ready` and the primary does not, or the attempt is a retry. Same
    /// worker key and timeouts.
    pub fallback_origin: Option<String>,
}

/// The job runner inside this process.
#[derive(Clone)]
pub struct WorkerConfig {
    pub concurrency: usize,
    pub lease: Duration,
    pub heartbeat: Duration,
    pub idle_poll: Duration,
    pub retry_backoff: Duration,
    pub gc_interval: Duration,
}

impl Default for WorkerConfig {
    fn default() -> Self {
        Self {
            concurrency: 1,
            lease: Duration::from_secs(30),
            heartbeat: Duration::from_secs(10),
            idle_poll: Duration::from_secs(1),
            retry_backoff: Duration::from_secs(10),
            gc_interval: Duration::from_secs(3600),
        }
    }
}

#[derive(Debug)]
pub struct ConfigError(String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

fn fail<T>(message: impl Into<String>) -> Result<T, ConfigError> {
    Err(ConfigError(message.into()))
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads the settings through `lookup`, which returns a variable's value.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let get = |name: &str| lookup(name).filter(|value| !value.trim().is_empty());
        let require =
            |name: &str| get(name).ok_or_else(|| ConfigError(format!("{name} is required")));

        let listen_text = get("MOVELOGIC_LISTEN").unwrap_or_else(|| "127.0.0.1:7318".into());
        let listen = SocketAddr::from_str(listen_text.trim())
            .map_err(|_| ConfigError("MOVELOGIC_LISTEN must be host:port".into()))?;
        let database = PgConnectOptions::from_str(&require("DATABASE_URL")?)
            .map_err(|_| ConfigError("DATABASE_URL is not a PostgreSQL URL".into()))?;
        let api_secret = require("MOVELOGIC_API_SECRET")?.into_bytes();
        if api_secret.len() < MIN_SECRET_LEN {
            return fail(format!(
                "MOVELOGIC_API_SECRET must be at least {MIN_SECRET_LEN} bytes"
            ));
        }
        let data_dir = PathBuf::from(require("MOVELOGIC_DATA_DIR")?);
        let public_url = match get("MOVELOGIC_PUBLIC_URL") {
            Some(url) => base_url("MOVELOGIC_PUBLIC_URL", &url)?,
            None if listen.ip().is_loopback() => format!("http://{listen}"),
            None => {
                return fail(
                    "MOVELOGIC_PUBLIC_URL is required unless MOVELOGIC_LISTEN is a loopback address",
                );
            }
        };
        let cors_origins = get("MOVELOGIC_CORS_ORIGINS")
            .map(|list| parse_origins(&list))
            .transpose()?
            .unwrap_or_default();
        let worker_key = require("MOVELOGIC_WORKER_KEY")?;
        if worker_key.len() < MIN_WORKER_KEY_LEN || HeaderValue::from_str(&worker_key).is_err() {
            return fail(format!(
                "MOVELOGIC_WORKER_KEY must be at least {MIN_WORKER_KEY_LEN} visible ASCII characters"
            ));
        }
        let origin = base_url(
            "MOVELOGIC_VISION_ORIGIN",
            &get("MOVELOGIC_VISION_ORIGIN").unwrap_or_else(|| "http://127.0.0.1:7317".into()),
        )?;
        let fallback_origin = match get("MOVELOGIC_VISION_FALLBACK_ORIGIN") {
            Some(url) => Some(base_url("MOVELOGIC_VISION_FALLBACK_ORIGIN", &url)?),
            None => None,
        };
        if fallback_origin.as_deref() == Some(origin.as_str()) {
            return Err(ConfigError(
                "MOVELOGIC_VISION_FALLBACK_ORIGIN must differ from MOVELOGIC_VISION_ORIGIN".into(),
            ));
        }
        let vision = VisionConfig {
            origin,
            fallback_origin,
            worker_key,
            timeout_base: seconds(&get, "MOVELOGIC_VISION_TIMEOUT_S", 60, 1..=3600)?,
            timeout_per_frame: seconds(&get, "MOVELOGIC_VISION_TIMEOUT_PER_FRAME_S", 30, 0..=600)?,
            progress_interval: Duration::from_secs(1),
            proposal_version: match get("MOVELOGIC_CV_PROPOSAL_VERSION")
                .as_deref()
                .map(str::trim)
            {
                None | Some("2") => Version::V2,
                Some("3") => Version::V3,
                Some(_) => {
                    return Err(ConfigError(
                        "MOVELOGIC_CV_PROPOSAL_VERSION must be 2 or 3".into(),
                    ));
                }
            },
        };
        let worker = WorkerConfig {
            concurrency: number(&get, "MOVELOGIC_WORKER_CONCURRENCY", 1, 1..=8)? as usize,
            ..WorkerConfig::default()
        };
        Ok(Self {
            listen,
            database,
            api_secret,
            data_dir,
            public_url,
            cors_origins,
            vision,
            worker,
        })
    }
}

fn number(
    get: &impl Fn(&str) -> Option<String>,
    name: &str,
    default: u64,
    range: std::ops::RangeInclusive<u64>,
) -> Result<u64, ConfigError> {
    let Some(text) = get(name) else {
        return Ok(default);
    };
    match text.trim().parse::<u64>() {
        Ok(value) if range.contains(&value) => Ok(value),
        _ => fail(format!(
            "{name} must be an integer in {}..={}",
            range.start(),
            range.end()
        )),
    }
}

fn seconds(
    get: &impl Fn(&str) -> Option<String>,
    name: &str,
    default: u64,
    range: std::ops::RangeInclusive<u64>,
) -> Result<Duration, ConfigError> {
    number(get, name, default, range).map(Duration::from_secs)
}

/// `scheme://authority` with an optional path, no query, no trailing slash.
fn base_url(name: &str, value: &str) -> Result<String, ConfigError> {
    let value = value.trim().trim_end_matches('/');
    let rest = value
        .strip_prefix("https://")
        .or_else(|| value.strip_prefix("http://"));
    match rest {
        Some(rest)
            if !rest.is_empty()
                && value.len() <= MAX_PUBLIC_URL_LEN
                && !rest.contains(['?', '#', ' '])
                && !rest.starts_with('/') =>
        {
            Ok(value.to_owned())
        }
        _ => fail(format!(
            "{name} must be an http(s) URL without query, at most {MAX_PUBLIC_URL_LEN} characters"
        )),
    }
}

/// Comma-separated exact origins: `scheme://host[:port]`.
fn parse_origins(list: &str) -> Result<Vec<HeaderValue>, ConfigError> {
    list.split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .map(|origin| {
            let authority = origin
                .strip_prefix("https://")
                .or_else(|| origin.strip_prefix("http://"))
                .filter(|rest| !rest.is_empty() && !rest.contains(['/', '?', '#']));
            match (authority, HeaderValue::from_str(origin)) {
                (Some(_), Ok(value)) => Ok(value),
                _ => fail(format!(
                    "MOVELOGIC_CORS_ORIGINS: {origin:?} is not an exact origin like https://app.example"
                )),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn base() -> HashMap<&'static str, String> {
        HashMap::from([
            ("DATABASE_URL", "postgres://u:p@db/movelogic".to_owned()),
            ("MOVELOGIC_API_SECRET", "s".repeat(32)),
            ("MOVELOGIC_DATA_DIR", "/var/lib/movelogic".to_owned()),
            ("MOVELOGIC_WORKER_KEY", "k".repeat(16)),
        ])
    }

    fn load(vars: &HashMap<&'static str, String>) -> Result<Config, ConfigError> {
        Config::from_lookup(|name| vars.get(name).cloned())
    }

    #[test]
    fn defaults_for_local_run() {
        let config = load(&base()).unwrap();
        assert_eq!(config.listen.to_string(), "127.0.0.1:7318");
        assert_eq!(config.public_url, "http://127.0.0.1:7318");
        assert_eq!(config.vision.origin, "http://127.0.0.1:7317");
        assert_eq!(config.vision.timeout_base, Duration::from_secs(60));
        assert_eq!(config.vision.timeout_per_frame, Duration::from_secs(30));
        assert_eq!(config.worker.concurrency, 1);
        assert!(config.cors_origins.is_empty());
        assert_eq!(config.vision.proposal_version, Version::V2);
    }

    #[test]
    fn proposal_version_asked_of_the_worker() {
        let mut vars = base();
        vars.insert("MOVELOGIC_CV_PROPOSAL_VERSION", "3".into());
        assert_eq!(load(&vars).unwrap().vision.proposal_version, Version::V3);
        vars.insert("MOVELOGIC_CV_PROPOSAL_VERSION", "2".into());
        assert_eq!(load(&vars).unwrap().vision.proposal_version, Version::V2);
        // Empty counts as unset, like every other setting.
        vars.insert("MOVELOGIC_CV_PROPOSAL_VERSION", " ".into());
        assert_eq!(load(&vars).unwrap().vision.proposal_version, Version::V2);
        for bad in ["4", "v3", "1"] {
            vars.insert("MOVELOGIC_CV_PROPOSAL_VERSION", bad.into());
            assert!(load(&vars).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn fallback_worker_origin_is_optional_and_distinct() {
        let mut vars = base();
        assert_eq!(load(&vars).unwrap().vision.fallback_origin, None);
        vars.insert("MOVELOGIC_VISION_FALLBACK_ORIGIN", " ".into());
        assert_eq!(load(&vars).unwrap().vision.fallback_origin, None);
        vars.insert(
            "MOVELOGIC_VISION_FALLBACK_ORIGIN",
            "http://vision-cpu:7317/".into(),
        );
        assert_eq!(
            load(&vars).unwrap().vision.fallback_origin.as_deref(),
            Some("http://vision-cpu:7317")
        );
        vars.insert(
            "MOVELOGIC_VISION_FALLBACK_ORIGIN",
            "http://127.0.0.1:7317".into(),
        );
        assert!(load(&vars).is_err(), "same origin as the primary");
        vars.insert(
            "MOVELOGIC_VISION_FALLBACK_ORIGIN",
            "ftp://vision-cpu".into(),
        );
        assert!(load(&vars).is_err());
    }

    #[test]
    fn refuses_short_or_missing_secret() {
        let mut vars = base();
        vars.insert("MOVELOGIC_API_SECRET", "s".repeat(31));
        assert!(load(&vars).is_err());
        vars.remove("MOVELOGIC_API_SECRET");
        assert!(load(&vars).is_err());
    }

    #[test]
    fn requires_public_url_off_loopback() {
        let mut vars = base();
        vars.insert("MOVELOGIC_LISTEN", "0.0.0.0:7318".into());
        assert!(load(&vars).is_err());
        vars.insert("MOVELOGIC_PUBLIC_URL", "https://api.example/".into());
        assert_eq!(load(&vars).unwrap().public_url, "https://api.example");
        vars.insert("MOVELOGIC_PUBLIC_URL", "ftp://api.example".into());
        assert!(load(&vars).is_err());
    }

    #[test]
    fn parses_exact_cors_origins() {
        let mut vars = base();
        vars.insert(
            "MOVELOGIC_CORS_ORIGINS",
            " https://a.example, http://127.0.0.1:5173 ,".into(),
        );
        let origins = load(&vars).unwrap().cors_origins;
        assert_eq!(origins, ["https://a.example", "http://127.0.0.1:5173"]);
        vars.insert("MOVELOGIC_CORS_ORIGINS", "https://a.example/app".into());
        assert!(load(&vars).is_err());
        vars.insert("MOVELOGIC_CORS_ORIGINS", "*".into());
        assert!(load(&vars).is_err());
    }

    #[test]
    fn bounds_numbers() {
        let mut vars = base();
        vars.insert("MOVELOGIC_WORKER_CONCURRENCY", "0".into());
        assert!(load(&vars).is_err());
        vars.insert("MOVELOGIC_WORKER_CONCURRENCY", "3".into());
        vars.insert("MOVELOGIC_VISION_TIMEOUT_S", "90".into());
        let config = load(&vars).unwrap();
        assert_eq!(config.worker.concurrency, 3);
        assert_eq!(config.vision.timeout_base, Duration::from_secs(90));
        vars.insert("MOVELOGIC_WORKER_KEY", "short".into());
        assert!(load(&vars).is_err());
    }
}
