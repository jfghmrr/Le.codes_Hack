//! End-to-end checks of API v2 against PostgreSQL and a fake CV worker.
//! `MOVELOGIC_TEST_DATABASE_URL=postgres:///movelogic_test cargo test`

mod common;

use common::{
    Harness, WORKER_KEY, Workers, capture, eventually, golden_proposal, golden_proposal_v3, jpeg,
    pair,
};
use movelogic_backend::ProposalVersion;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use std::time::{Duration, SystemTime};
use uuid::Uuid;

fn previews_of(status: &Value) -> Vec<(String, String)> {
    status["previews"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            (
                p["frame_id"].as_str().unwrap().to_owned(),
                p["url"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_scan_preflight_allows_only_the_configured_origin() {
    use reqwest::header::{
        ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
        ACCESS_CONTROL_REQUEST_HEADERS, ACCESS_CONTROL_REQUEST_METHOD, ORIGIN, VARY,
    };

    let origin = "https://le.codes";
    let Some(h) = Harness::start_with_origins(Workers::Off, vec![origin.parse().unwrap()]).await
    else {
        return;
    };
    let route = format!("{}/api/v2/scans", h.base);
    for (site, allowed) in [(origin, true), ("https://other.example", false)] {
        let response = h
            .http
            .request(Method::OPTIONS, &route)
            .header(ORIGIN, site)
            .header(ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(ACCESS_CONTROL_REQUEST_HEADERS, "authorization,content-type")
            .send()
            .await
            .unwrap();
        assert!(response.status().is_success());
        let headers = response.headers();
        if allowed {
            assert_eq!(headers[ACCESS_CONTROL_ALLOW_ORIGIN], origin);
            assert!(
                headers[ACCESS_CONTROL_ALLOW_METHODS]
                    .to_str()
                    .unwrap()
                    .contains("POST")
            );
            assert!(
                headers[ACCESS_CONTROL_ALLOW_HEADERS]
                    .to_str()
                    .unwrap()
                    .contains("authorization")
            );
            assert!(headers[VARY].to_str().unwrap().contains("origin"));
        } else {
            assert!(!headers.contains_key(ACCESS_CONTROL_ALLOW_ORIGIN));
        }
    }
    let response = h
        .http
        .post(&route)
        .header(ORIGIN, origin)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(response.headers()[ACCESS_CONTROL_ALLOW_ORIGIN], origin);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scan_reaches_ready_with_result_and_previews() {
    let Some(h) = Harness::start(Workers::On).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let (f0, f1) = (jpeg(10), jpeg(200));
    // Uploaded in array order (f1 first); the CV worker gets them by `order`.
    let body = capture(Uuid::new_v4(), &[("f1", 1, &f1), ("f0", 0, &f0)]);
    let (status, queued) = h
        .submit(&owner, &body, &[("f1", f1.clone()), ("f0", f0.clone())])
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    assert_eq!(queued["schema_version"], 2);
    assert_eq!(queued["frames_total"], 2);
    assert_eq!(previews_of(&queued).len(), 2);
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();

    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(done["poll_after_ms"], 0);
    assert_eq!(done["error"], Value::Null);
    assert_eq!(done["result"]["kind"], "scene_proposal");
    assert_eq!(done["result"]["frames"].as_array().unwrap().len(), 2);
    assert!(done["created_at"].as_str().unwrap().ends_with('Z'));

    let calls = h.vision.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].key.as_deref(), Some(WORKER_KEY));
    // By default the worker is asked exactly as before the v3 extension.
    assert_eq!(calls[0].proposal_version, None);
    assert_eq!(calls[0].job["job_id"], json!(scan_id));
    assert_eq!(calls[0].job["capture"]["room_hint"]["width_m"], 4.6);
    assert_eq!(
        calls[0].frames,
        [("f0".to_owned(), f0.len()), ("f1".to_owned(), f1.len())]
    );

    // Originals go when the job ends; previews stay.
    let dir = h.scan_dir(&scan_id);
    assert!(eventually(|| !dir.join("frames").exists()).await);
    for (frame_id, url) in previews_of(&done) {
        assert!(
            dir.join("previews")
                .join(format!("{frame_id}.jpg"))
                .exists()
        );
        let response = h.http.get(&url).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "image/jpeg");
        assert_eq!(response.headers()["cache-control"], "private, max-age=600");
        let bytes = response.bytes().await.unwrap();
        let preview = image::load_from_memory(&bytes).unwrap();
        assert_eq!((preview.width(), preview.height()), (320, 240));
    }
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn owners_are_isolated_and_requests_are_idempotent() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let stranger = h.token("session-b", None);
    let (f0, f1) = (jpeg(1), jpeg(2));
    let request_id = Uuid::new_v4();
    let body = capture(request_id, &[("f0", 0, &f0), ("f1", 1, &f1)]);
    let frames = [("f0", f0.clone()), ("f1", f1.clone())];
    let (status, first) = h.submit(&owner, &body, &frames).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{first}");
    let scan_id = first["scan_id"].as_str().unwrap().to_owned();
    assert_eq!(first["state"], "queued");
    assert_eq!(first["queue_position"], 0);

    // Another owner cannot tell the scan exists.
    for (method, path) in [
        (Method::GET, format!("/api/v2/scans/{scan_id}")),
        (Method::POST, format!("/api/v2/scans/{scan_id}/cancel")),
        (Method::DELETE, format!("/api/v2/scans/{scan_id}")),
    ] {
        let (status, error) = h.call(method, &path, Some(&stranger)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(error["error"]["code"], "NOT_FOUND");
    }
    let (status, _) = h
        .call(Method::GET, "/api/v2/scans/not-a-uuid", Some(&owner))
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // The same request again: the same scan, stored once.
    let (status, again) = h.submit(&owner, &body, &frames).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again["scan_id"], json!(scan_id));
    let (rows,): (i64,) = sqlx::query_as("SELECT count(*) FROM scan_jobs")
        .fetch_one(h.pool())
        .await
        .unwrap();
    assert_eq!(rows, 1);

    // A different payload under the same request_id.
    let changed = jpeg(3);
    let changed_body = capture(request_id, &[("f0", 0, &f0), ("f1", 1, &changed)]);
    let (status, conflict) = h
        .submit(
            &owner,
            &changed_body,
            &[("f0", f0.clone()), ("f1", changed)],
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(conflict["error"]["code"], "CONFLICT");
    assert_eq!(
        std::fs::read_dir(h.data_dir.path().join("scans"))
            .unwrap()
            .count(),
        1,
        "a refused upload leaves no files"
    );

    // Another session may reuse the request_id for its own scan.
    let (status, other) = h.submit(&stranger, &body, &frames).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert_ne!(other["scan_id"], json!(scan_id));

    // Without a valid token nothing is reachable.
    let (status, error) = h
        .call(Method::GET, &format!("/api/v2/scans/{scan_id}"), None)
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(error["error"]["code"], "UNAUTHENTICATED");
    let forged = format!("{}x", &owner[..owner.len() - 1]);
    let (status, _) = h
        .call(
            Method::GET,
            &format!("/api/v2/scans/{scan_id}"),
            Some(&forged),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guest_scans_move_to_the_account_on_claim() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let guest = h.token("session-a", None);
    let account = h.token("session-a", Some("user-1"));
    let account_elsewhere = h.token("session-z", Some("user-1"));
    let f0 = jpeg(5);
    let (status, queued) = h
        .submit(
            &guest,
            &capture(Uuid::new_v4(), &[("f0", 0, &f0)]),
            &[("f0", f0.clone())],
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let path = format!("/api/v2/scans/{}", queued["scan_id"].as_str().unwrap());
    assert_eq!(
        h.call(Method::GET, &path, Some(&account_elsewhere)).await.0,
        StatusCode::NOT_FOUND
    );

    let (status, claimed) = h
        .call(Method::POST, "/api/v2/scans/claim", Some(&account))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(claimed, json!({"claimed": 1}));
    let (_, claimed) = h
        .call(Method::POST, "/api/v2/scans/claim", Some(&account))
        .await;
    assert_eq!(claimed, json!({"claimed": 0}));
    let (_, guest_claim) = h
        .call(Method::POST, "/api/v2/scans/claim", Some(&guest))
        .await;
    assert_eq!(guest_claim, json!({"claimed": 0}));

    assert_eq!(
        h.call(Method::GET, &path, Some(&account)).await.0,
        StatusCode::OK
    );
    assert_eq!(
        h.call(Method::GET, &path, Some(&account_elsewhere)).await.0,
        StatusCode::OK
    );
    assert_eq!(
        h.call(Method::GET, &path, Some(&guest)).await.0,
        StatusCode::NOT_FOUND
    );
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_delete_previews_and_quotas() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let f0 = jpeg(7);
    let submit = |seed: u8| {
        let bytes = jpeg(seed);
        (capture(Uuid::new_v4(), &[("f0", 0, &bytes)]), bytes)
    };

    // Cancel while queued.
    let (status, first) = h
        .submit(
            &owner,
            &capture(Uuid::new_v4(), &[("f0", 0, &f0)]),
            &[("f0", f0.clone())],
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let first_id = first["scan_id"].as_str().unwrap().to_owned();
    let (status, cancelled) = h
        .call(
            Method::POST,
            &format!("/api/v2/scans/{first_id}/cancel"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["error"]["code"], "CANCELLED");
    assert_eq!(cancelled["error"]["retryable"], false);
    assert_eq!(cancelled["poll_after_ms"], 0);
    assert!(!h.scan_dir(&first_id).join("frames").exists());
    assert!(h.scan_dir(&first_id).join("previews/f0.jpg").exists());
    // Cancelling again changes nothing.
    let (status, again) = h
        .call(
            Method::POST,
            &format!("/api/v2/scans/{first_id}/cancel"),
            Some(&owner),
        )
        .await;
    assert_eq!(
        (status, &again["state"]),
        (StatusCode::OK, &json!("cancelled"))
    );

    // Signed previews: any change to the URL is a 404.
    let (frame_id, url) = previews_of(&cancelled).remove(0);
    assert_eq!(frame_id, "f0");
    assert_eq!(
        h.http.get(&url).send().await.unwrap().status(),
        StatusCode::OK
    );
    let (path, query) = url.split_once('?').unwrap();
    let sig = query.split_once("&sig=").unwrap().1;
    let exp: i64 = query
        .trim_start_matches("exp=")
        .split('&')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let flipped = if sig.starts_with('A') {
        sig.replacen('A', "B", 1)
    } else {
        format!("A{}", &sig[1..])
    };
    let tampered = [
        format!("{path}?exp={exp}&sig={flipped}"),
        format!("{path}?exp={}&sig={sig}", exp + 1),
        format!("{path}?exp={exp}"),
        path.to_owned(),
        format!("{}?{query}", path.replace("/f0/", "/f1/")),
        format!(
            "{}?{query}",
            path.replace(&first_id, &Uuid::new_v4().to_string())
        ),
    ];
    for bad in tampered {
        let response = h.http.get(&bad).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{bad}");
        let error: Value = response.json().await.unwrap();
        assert_eq!(error["error"]["code"], "NOT_FOUND");
    }

    // Two active scans per owner.
    let (a, a_bytes) = submit(20);
    let (b, b_bytes) = submit(21);
    let (c, c_bytes) = submit(22);
    assert_eq!(
        h.submit(&owner, &a, &[("f0", a_bytes)]).await.0,
        StatusCode::ACCEPTED
    );
    let (status, second) = h.submit(&owner, &b, &[("f0", b_bytes)]).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let (status, limited) = h.submit(&owner, &c, &[("f0", c_bytes.clone())]).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited["error"]["code"], "RATE_LIMIT");
    assert_eq!(limited["error"]["retryable"], true);

    // Delete removes the row and every file.
    let second_id = second["scan_id"].as_str().unwrap().to_owned();
    assert!(h.scan_dir(&second_id).exists());
    let (status, _) = h
        .call(
            Method::DELETE,
            &format!("/api/v2/scans/{second_id}"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!h.scan_dir(&second_id).exists());
    let (status, _) = h
        .call(
            Method::GET,
            &format!("/api/v2/scans/{second_id}"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // A slot is free again.
    assert_eq!(
        h.submit(&owner, &c, &[("f0", c_bytes)]).await.0,
        StatusCode::ACCEPTED
    );
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn uploads_are_checked_while_reading() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let f0 = jpeg(9);
    let ok = capture(Uuid::new_v4(), &[("f0", 0, &f0)]);
    let expect = |code: &'static str, status: StatusCode| {
        move |(actual, body): (StatusCode, Value)| {
            assert_eq!(actual, status, "{body}");
            assert_eq!(body["error"]["code"], code, "{body}");
        }
    };

    // Wrong part name, wrong file name, extra parts.
    expect("INVALID_INPUT", StatusCode::BAD_REQUEST)(
        h.submit(&owner, &ok, &[("f1", f0.clone())]).await,
    );
    expect("INVALID_INPUT", StatusCode::BAD_REQUEST)(
        h.submit(&owner, &ok, &[("f0", f0.clone()), ("f1", f0.clone())])
            .await,
    );
    expect("INVALID_INPUT", StatusCode::BAD_REQUEST)(h.submit(&owner, &ok, &[]).await);
    // byte_size must match.
    let short = capture(Uuid::new_v4(), &[("f0", 0, &f0[..f0.len() - 1])]);
    expect("INVALID_INPUT", StatusCode::BAD_REQUEST)(
        h.submit(&owner, &short, &[("f0", f0.clone())]).await,
    );
    // Type by magic bytes.
    let gif = b"GIF89a-not-a-supported-image".to_vec();
    let gif_capture = capture(Uuid::new_v4(), &[("f0", 0, &gif)]);
    expect("UNSUPPORTED_MEDIA", StatusCode::UNSUPPORTED_MEDIA_TYPE)(
        h.submit(&owner, &gif_capture, &[("f0", gif.clone())]).await,
    );
    // JPEG magic, no image.
    let mut broken = vec![0xff, 0xd8, 0xff, 0xe0];
    broken.extend_from_slice(&[0x42; 200]);
    let broken_capture = capture(Uuid::new_v4(), &[("f0", 0, &broken)]);
    expect("INVALID_INPUT", StatusCode::UNPROCESSABLE_ENTITY)(
        h.submit(&owner, &broken_capture, &[("f0", broken.clone())])
            .await,
    );
    // Schema of the capture.
    let mut bad = ok.clone();
    bad["frames"][0]["frame_id"] = json!("frame-0");
    expect("INVALID_INPUT", StatusCode::BAD_REQUEST)(
        h.submit(&owner, &bad, &[("f0", f0.clone())]).await,
    );
    let nine: Vec<Value> = (0..9)
        .map(|i| json!({"frame_id": format!("f{i}"), "order": i % 8, "source": "camera", "byte_size": 10}))
        .collect();
    let mut many = ok.clone();
    many["frames"] = json!(nine);
    expect("PHOTO_LIMIT", StatusCode::UNPROCESSABLE_ENTITY)(h.submit(&owner, &many, &[]).await);
    let mut huge = ok.clone();
    huge["frames"][0]["byte_size"] = json!(12 * 1024 * 1024 + 1);
    expect("PAYLOAD_TOO_LARGE", StatusCode::PAYLOAD_TOO_LARGE)(h.submit(&owner, &huge, &[]).await);
    // Not multipart at all.
    let response = h
        .http
        .post(format!("{}/api/v2/scans", h.base))
        .bearer_auth(&owner)
        .json(&ok)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // Nothing was stored by any of these.
    let scans = h.data_dir.path().join("scans");
    assert!(eventually(|| std::fs::read_dir(&scans).unwrap().count() == 0).await);
    let (rows,): (i64,) = sqlx::query_as("SELECT count(*) FROM scan_jobs")
        .fetch_one(h.pool())
        .await
        .unwrap();
    assert_eq!(rows, 0);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn expired_lease_is_reclaimed() {
    let Some(mut h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let (body, frames) = pair(30);
    let (status, queued) = h.submit(&owner, &body, &frames).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    // A worker took the job and died: its lease ran out a second ago.
    sqlx::query(
        "UPDATE scan_jobs SET state = 'running', worker_id = 'dead-worker', attempts = 1,
             started_at = now(), lease_until = now() - interval '1 second', stage = 'depth'
         WHERE id = $1::uuid",
    )
    .bind(&scan_id)
    .execute(h.pool())
    .await
    .unwrap();
    let (_, running) = h
        .call(
            Method::GET,
            &format!("/api/v2/scans/{scan_id}"),
            Some(&owner),
        )
        .await;
    assert_eq!(running["state"], "running");
    assert_eq!(running["stage"], "depth");
    assert_eq!(running["poll_after_ms"], 1500);

    h.start_workers();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(h.attempts(&scan_id).await, 2);
    assert_eq!(h.vision.calls().len(), 1);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn transient_worker_errors_are_retried() {
    let Some(h) = Harness::start(Workers::On).await else {
        return;
    };
    h.vision.then(
        503,
        json!({"error": {"code": "RECOGNITION_UNAVAILABLE", "retryable": true, "message": "models loading"}}),
    );
    h.vision.then(
        429,
        json!({"error": {"code": "RATE_LIMIT", "retryable": true, "message": "worker busy"}}),
    );
    let owner = h.token("session-a", None);
    let (body, frames) = pair(40);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(h.attempts(&scan_id).await, 3);
    assert_eq!(h.vision.calls().len(), 3);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_ready_fallback_worker_takes_jobs_only_while_the_primary_is_not_ready() {
    let Some(h) = Harness::start_with_fallback(Workers::On).await else {
        return;
    };
    let fallback = h.fallback.clone().expect("fallback worker");
    let owner = h.token("session-a", None);
    let ready = |h: &Harness| {
        let http = h.http.clone();
        let url = format!("{}/ready", h.base);
        async move {
            http.get(url)
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        }
    };

    // Primary ready: the fallback is not used.
    let (body, frames) = pair(41);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let done = h.wait(&owner, queued["scan_id"].as_str().unwrap()).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!((h.vision.calls().len(), fallback.calls().len()), (1, 0));
    let status = ready(&h).await;
    assert_eq!(
        (
            status["status"].as_str(),
            status["fallback_worker"].as_str()
        ),
        (Some("ready"), Some("ready"))
    );

    // Primary failed (for example the GPU host is down): one attempt, sent to the fallback only.
    h.vision.set_health("failed");
    let (body, frames) = pair(42);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!((h.vision.calls().len(), fallback.calls().len()), (1, 1));
    assert_eq!(h.attempts(&scan_id).await, 1);
    assert_eq!(fallback.calls()[0].key.as_deref(), Some(WORKER_KEY));

    // Both not ready: the job goes to the primary as before and its failure is a bounded, retried attempt.
    fallback.set_health("loading");
    h.vision.then(
        503,
        json!({"error": {"code": "RECOGNITION_UNAVAILABLE", "retryable": true, "message": "models failed"}}),
    );
    let (body, frames) = pair(43);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(h.attempts(&scan_id).await, 2);
    assert_eq!((h.vision.calls().len(), fallback.calls().len()), (3, 1));
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_goes_to_a_ready_fallback_after_the_primary_failed_the_attempt() {
    let Some(h) = Harness::start_with_fallback(Workers::On).await else {
        return;
    };
    let fallback = h.fallback.clone().expect("fallback worker");
    let owner = h.token("session-a", None);
    // The primary reports ready but is still busy with an earlier, abandoned request (or ran out of GPU
    // memory): its /health stays "ready", so only its answer to the attempt shows it. The retry goes to the
    // fallback instead of waiting for the same worker again.
    for (seed, status, code) in [
        (51, 429, "RATE_LIMIT"),
        (52, 503, "RECOGNITION_UNAVAILABLE"),
    ] {
        let before = (h.vision.calls().len(), fallback.calls().len());
        h.vision.then(
            status,
            json!({"error": {"code": code, "retryable": true, "message": "worker busy"}}),
        );
        let (body, frames) = pair(seed);
        let (_, queued) = h.submit(&owner, &body, &frames).await;
        let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
        let done = h.wait(&owner, &scan_id).await;
        assert_eq!(done["state"], "ready", "{done}");
        assert_eq!(h.attempts(&scan_id).await, 2);
        assert_eq!(
            (h.vision.calls().len(), fallback.calls().len()),
            (before.0 + 1, before.1 + 1),
            "{status}: one attempt on each worker"
        );
    }
    // Without a ready fallback the retry stays on the primary, as before.
    fallback.set_health("loading");
    h.vision.then(
        429,
        json!({"error": {"code": "RATE_LIMIT", "retryable": true, "message": "worker busy"}}),
    );
    let before = (h.vision.calls().len(), fallback.calls().len());
    let (body, frames) = pair(53);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(
        (h.vision.calls().len(), fallback.calls().len()),
        (before.0 + 2, before.1)
    );
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_connection_that_breaks_mid_request_is_retried() {
    let Some((h, dying)) = Harness::start_with_dying_primary().await else {
        return;
    };
    let fallback = h.fallback.clone().expect("fallback worker");
    let owner = h.token("session-a", None);
    // Found on the staging stack: a GPU worker killed in the middle of a job closed the connection before
    // answering, and the scan failed at once although the worker keeps no state and the CPU fallback was
    // ready. The attempt now counts as transient, so the retry goes to the ready fallback.
    let (body, frames) = pair(61);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "ready", "{done}");
    assert_eq!(h.attempts(&scan_id).await, 2);
    assert_eq!((dying.dropped(), fallback.calls().len()), (1, 1));
    // Without a ready fallback the same worker is tried again, at most MAX_ATTEMPTS times in total, and the
    // scan then fails with a retryable error.
    fallback.set_health("loading");
    let (body, frames) = pair(62);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "failed", "{done}");
    assert_eq!(done["error"]["code"], "RECOGNITION_UNAVAILABLE", "{done}");
    assert_eq!(done["error"]["retryable"], true, "{done}");
    assert_eq!(h.attempts(&scan_id).await, 3);
    assert_eq!((dying.dropped(), fallback.calls().len()), (4, 1));
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn permanent_and_exhausted_failures_end_the_job() {
    let Some(h) = Harness::start(Workers::On).await else {
        return;
    };
    let owner = h.token("session-a", None);

    // 422: no retry.
    h.vision.then(
        422,
        json!({"error": {"code": "INVALID_INPUT", "retryable": false, "message": "no usable floor"}}),
    );
    let f0 = jpeg(50);
    let (_, queued) = h
        .submit(
            &owner,
            &capture(Uuid::new_v4(), &[("f0", 0, &f0)]),
            &[("f0", f0.clone())],
        )
        .await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let failed = h.wait(&owner, &scan_id).await;
    assert_eq!(failed["state"], "failed", "{failed}");
    assert_eq!(
        failed["error"],
        json!({"code": "INVALID_INPUT", "retryable": false, "message": "no usable floor"})
    );
    assert_eq!(failed["result"], Value::Null);
    assert_eq!(h.attempts(&scan_id).await, 1);
    assert_eq!(h.vision.calls().len(), 1);
    let frames_dir = h.scan_dir(&scan_id).join("frames");
    assert!(eventually(|| !frames_dir.exists()).await);
    assert!(h.scan_dir(&scan_id).join("previews/f0.jpg").exists());

    // An answer that breaks the contract is not retried either.
    let mut broken = common::golden_proposal();
    broken["frames"][0]["pose"]["world_from_camera"] =
        json!([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    h.vision.then(200, broken);
    let (body, frames) = pair(51);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let invalid_id = queued["scan_id"].as_str().unwrap().to_owned();
    let invalid = h.wait(&owner, &invalid_id).await;
    assert_eq!(invalid["state"], "failed");
    assert_eq!(invalid["error"]["code"], "INTERNAL");
    assert!(
        invalid["error"]["message"]
            .as_str()
            .unwrap()
            .contains("world_from_camera"),
        "{invalid}"
    );
    assert_eq!(h.attempts(&invalid_id).await, 1);

    // Three transient failures in a row: the job fails as retryable.
    for _ in 0..3 {
        h.vision.then(
            503,
            json!({"error": {"code": "RECOGNITION_UNAVAILABLE", "retryable": true, "message": "down"}}),
        );
    }
    let f2 = jpeg(52);
    let (_, queued) = h
        .submit(
            &owner,
            &capture(Uuid::new_v4(), &[("f0", 0, &f2)]),
            &[("f0", f2.clone())],
        )
        .await;
    let exhausted_id = queued["scan_id"].as_str().unwrap().to_owned();
    let exhausted = h.wait(&owner, &exhausted_id).await;
    assert_eq!(exhausted["state"], "failed");
    assert_eq!(exhausted["error"]["code"], "RECOGNITION_UNAVAILABLE");
    assert_eq!(exhausted["error"]["retryable"], true);
    assert_eq!(h.attempts(&exhausted_id).await, 3);
    h.finish().await;
}

fn object_ids(proposal: &Value) -> Vec<&str> {
    proposal["objects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["object_id"].as_str().unwrap())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn extended_categories_reach_only_clients_that_ask() {
    let Some(h) = Harness::start_with(Workers::On, vec![], ProposalVersion::V3).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let mut proposal = golden_proposal_v3();
    proposal["quality"] = json!("complete");
    proposal["warnings"]
        .as_array_mut()
        .unwrap()
        .retain(|warning| warning["code"] != "room_partial");
    h.vision.then(200, proposal);
    let (body, frames) = pair(70);
    let (status, queued) = h.submit(&owner, &body, &frames).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{queued}");
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let path = format!("/api/v2/scans/{scan_id}");

    // A client that does not ask gets v2: four categories, extended items gone.
    let v2 = h.wait(&owner, &scan_id).await;
    assert_eq!(v2["state"], "ready", "{v2}");
    let result = &v2["result"];
    assert_eq!(result["schema_version"], 2);
    assert_eq!(result["quality"], "partial");
    assert!(
        result["warnings"]
            .as_array()
            .unwrap()
            .contains(&json!({"code":"room_partial"}))
    );
    assert_eq!(object_ids(result), ["o0", "o1", "o2", "o3"]);
    assert_eq!(result["objects"][2]["category"], "chair");
    assert!(result["objects"][1].get("subtype").is_none());
    assert_eq!(result["observations"].as_array().unwrap().len(), 6);
    assert_eq!(h.vision.calls()[0].proposal_version.as_deref(), Some("3"));

    let (status, explicit) = h
        .call(
            Method::GET,
            &format!("{path}?proposal_version=2"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(explicit["result"], *result);

    // A client that asks gets v3; a later client asking for 4 gets 3 as well.
    for asked in ["3", "4"] {
        let (status, v3) = h
            .call(
                Method::GET,
                &format!("{path}?proposal_version={asked}"),
                Some(&owner),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{v3}");
        assert_eq!(v3["result"]["schema_version"], 3);
        assert_eq!(v3["result"]["quality"], "complete");
        assert_eq!(
            object_ids(&v3["result"]),
            ["o0", "o1", "o2", "o3", "o4", "o5"]
        );
        assert_eq!(v3["result"]["objects"][4]["subtype"], "refrigerator");
        assert_eq!(v3["result"]["objects"][2]["category"], "armchair");
    }
    let (status, cancelled) = h
        .call(
            Method::POST,
            &format!("{path}/cancel?proposal_version=3"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cancelled["state"], "ready");
    assert_eq!(cancelled["result"]["schema_version"], 3);
    // The same upload again answers with the existing scan in the asked version.
    let (status, replayed) = h
        .submit_at("/api/v2/scans?proposal_version=3", &owner, &body, &frames)
        .await;
    assert_eq!(status, StatusCode::OK, "{replayed}");
    assert_eq!(replayed["scan_id"], json!(scan_id));
    assert_eq!(replayed["result"]["schema_version"], 3);
    let (status, replayed) = h.submit(&owner, &body, &frames).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replayed["result"], *result);

    for bad in ["1", "abc", "3.0", ""] {
        let (status, error) = h
            .call(
                Method::GET,
                &format!("{path}?proposal_version={bad}"),
                Some(&owner),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad:?}: {error}");
        assert_eq!(error["error"]["code"], "INVALID_INPUT");
    }
    // Other query parameters are ignored, as before.
    let (status, _) = h
        .call(Method::GET, &format!("{path}?unrelated=1"), Some(&owner))
        .await;
    assert_eq!(status, StatusCode::OK);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_v3_answer_that_was_not_asked_for_fails_the_job() {
    let Some(h) = Harness::start(Workers::On).await else {
        return;
    };
    let owner = h.token("session-a", None);
    h.vision.then(200, golden_proposal_v3());
    let (body, frames) = pair(71);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let failed = h.wait(&owner, &scan_id).await;
    assert_eq!(failed["state"], "failed", "{failed}");
    assert_eq!(failed["error"]["code"], "INTERNAL");
    assert!(
        failed["error"]["message"]
            .as_str()
            .unwrap()
            .contains("schema_version 3 was not asked for"),
        "{failed}"
    );
    assert_eq!(h.vision.calls()[0].proposal_version, None);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn planner_health_and_errors() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let token = h.token("session-a", None);
    let plan = json!({
        "schema_version": 1, "room_width_m": 5.0, "room_depth_m": 4.0, "object_id": "chair",
        "object": {"pose": {"x": 1.0, "z": 2.0, "yaw_deg": 0}, "width_m": 0.6, "depth_m": 0.6},
        "goal": {"x": 4.0, "z": 2.0, "yaw_deg": 0}, "obstacles": []
    });
    let url = format!("{}/api/v2/planner/plan", h.base);
    let response = h
        .http
        .post(&url)
        .bearer_auth(&token)
        .json(&plan)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let result: Value = response.json().await.unwrap();
    assert_eq!(result["status"], "found");
    assert_eq!(
        h.http.post(&url).json(&plan).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    let response = h
        .http
        .post(&url)
        .bearer_auth(&token)
        .header("content-type", "application/json")
        .body(vec![b' '; 17 * 1024])
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let error: Value = response.json().await.unwrap();
    assert_eq!(error["error"]["code"], "PAYLOAD_TOO_LARGE");
    let (status, _) = h.call(Method::POST, "/api/v1/planner", Some(&token)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let health = h
        .http
        .get(format!("{}/health", h.base))
        .send()
        .await
        .unwrap();
    assert_eq!(health.text().await.unwrap(), "ok");
    let (status, ready) = h.call(Method::GET, "/ready", None).await;
    assert_eq!(status, StatusCode::OK, "{ready}");
    assert_eq!(
        ready,
        json!({"status": "ready", "database": "ok", "storage": "ok", "worker": "ready"})
    );
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_while_running_discards_the_result() {
    let Some(h) = Harness::start(Workers::On).await else {
        return;
    };
    h.vision
        .then_after(Duration::from_millis(1500), 200, golden_proposal());
    let owner = h.token("session-a", None);
    let (body, frames) = pair(60);
    let (_, queued) = h.submit(&owner, &body, &frames).await;
    let scan_id = queued["scan_id"].as_str().unwrap().to_owned();
    let path = format!("/api/v2/scans/{scan_id}");
    let mut running = Value::Null;
    for _ in 0..100 {
        running = h.call(Method::GET, &path, Some(&owner)).await.1;
        if running["state"] == "running" && running["stage"] == "depth" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        running["stage"], "depth",
        "the stage comes from the worker: {running}"
    );
    let (status, pending) = h
        .call(Method::POST, &format!("{path}/cancel"), Some(&owner))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(pending["state"], "running");
    let done = h.wait(&owner, &scan_id).await;
    assert_eq!(done["state"], "cancelled", "{done}");
    assert_eq!(done["result"], Value::Null);
    assert_eq!(done["error"]["code"], "CANCELLED");
    let frames_dir = h.scan_dir(&scan_id).join("frames");
    assert!(eventually(|| !frames_dir.exists()).await);
    assert_eq!(h.vision.calls().len(), 1);
    h.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retention_removes_expired_scans_and_leftovers() {
    let Some(mut h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("session-a", None);
    let (body, frames) = pair(70);
    let expired = h.submit(&owner, &body, &frames).await.1["scan_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (body, frames) = pair(71);
    let leftover = h.submit(&owner, &body, &frames).await.1["scan_id"]
        .as_str()
        .unwrap()
        .to_owned();
    h.call(
        Method::POST,
        &format!("/api/v2/scans/{expired}/cancel"),
        Some(&owner),
    )
    .await;
    sqlx::query(
        "UPDATE scan_jobs SET expires_at = now() - interval '1 second' WHERE id = $1::uuid",
    )
    .bind(&expired)
    .execute(h.pool())
    .await
    .unwrap();
    // Ended two minutes ago, but its originals are still on disk.
    sqlx::query(
        "UPDATE scan_jobs SET state = 'failed', error_code = 'INTERNAL',
             finished_at = now() - interval '2 minutes'
         WHERE id = $1::uuid",
    )
    .bind(&leftover)
    .execute(h.pool())
    .await
    .unwrap();
    assert!(h.scan_dir(&leftover).join("frames").exists());
    // Directories without a job: one old, one possibly still uploading.
    let old_orphan = h.scan_dir(&Uuid::new_v4().to_string());
    let young_orphan = h.scan_dir(&Uuid::new_v4().to_string());
    for dir in [&old_orphan, &young_orphan] {
        std::fs::create_dir_all(dir.join("previews")).unwrap();
    }
    std::fs::File::open(&old_orphan)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(7 * 3600))
        .unwrap();

    h.start_background();
    let expired_dir = h.scan_dir(&expired);
    let leftover_frames = h.scan_dir(&leftover).join("frames");
    assert!(
        eventually(|| !expired_dir.exists() && !leftover_frames.exists() && !old_orphan.exists())
            .await
    );
    assert!(young_orphan.exists());
    assert!(h.scan_dir(&leftover).join("previews/f0.jpg").exists());
    let rows: Vec<(String, bool)> = sqlx::query_as(
        "SELECT id::text, originals_deleted_at IS NOT NULL FROM scan_jobs ORDER BY id",
    )
    .fetch_all(h.pool())
    .await
    .unwrap();
    assert_eq!(rows, [(leftover.clone(), true)]);
    let (status, _) = h
        .call(
            Method::GET,
            &format!("/api/v2/scans/{expired}"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    h.finish().await;
}

#[tokio::test]
async fn deleting_a_scan_does_not_return_its_daily_slot() {
    let Some(h) = Harness::start(Workers::Off).await else {
        return;
    };
    let owner = h.token("quota-session", None);
    for _ in 0..29 {
        sqlx::query("INSERT INTO scan_uploads (owner_sid) VALUES ('quota-session')")
            .execute(h.pool())
            .await
            .unwrap();
    }
    let bytes = jpeg(11);
    let (status, body) = h
        .submit(
            &owner,
            &capture(Uuid::new_v4(), &[("f0", 0, &bytes)]),
            &[("f0", bytes.clone())],
        )
        .await;
    assert_eq!(
        status,
        StatusCode::ACCEPTED,
        "the 30th upload of the day is allowed"
    );
    let scan_id = body["scan_id"].as_str().unwrap().to_owned();
    let (status, _) = h
        .call(
            reqwest::Method::DELETE,
            &format!("/api/v2/scans/{scan_id}"),
            Some(&owner),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body) = h
        .submit(
            &owner,
            &capture(Uuid::new_v4(), &[("f0", 0, &bytes)]),
            &[("f0", bytes.clone())],
        )
        .await;
    assert_eq!(
        status,
        StatusCode::TOO_MANY_REQUESTS,
        "deleting must not free a daily slot"
    );
    assert_eq!(body["error"]["code"], "RATE_LIMIT");
    h.finish().await;
}
