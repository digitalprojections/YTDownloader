use std::process::Command;

#[test]
fn help_is_successful_without_backend() {
    let out = Command::new(env!("CARGO_BIN_EXE_yt-downloader"))
        .arg("--help")
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stdout).contains("Usage:"));
}

#[test]
fn invalid_url_fails_before_download() {
    let out = Command::new(env!("CARGO_BIN_EXE_yt-downloader"))
        .arg("https://example.org/video")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn missing_backend_is_unavailable_not_success() {
    let out = Command::new(env!("CARGO_BIN_EXE_yt-downloader"))
        .args([
            "--backend",
            "nonexistent-downloader-12345",
            "https://youtu.be/a",
        ])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("Unavailable"));
}
