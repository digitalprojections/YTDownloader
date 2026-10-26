use std::ffi::OsString;
use std::path::PathBuf;

pub const HELP: &str = "YTDownloader — download YouTube videos\n\nUsage: yt-downloader [OPTIONS] URL\n\n  -o, --output DIR    Destination (default: downloads)\n  --quality HEIGHT    Maximum height: 360, 480, 720, 1080, 1440, 2160, best\n  --audio             Extract MP3 audio (requires FFmpeg)\n  --subtitles         Extract timed SRT subtitles without video\n  --sub-lang CODE     Subtitle language (default: en; or all)\n  --playlist          Download the entire linked playlist\n  --list-formats      List available formats without downloading\n  --backend PATH      Path to yt-dlp executable\n  -h, --help          Show help\n  -V, --version       Show version\n\nExample: yt-downloader --quality 1080 -o downloads https://youtu.be/VIDEO_ID";

#[derive(Debug, PartialEq)]
pub struct Options {
    pub url: String,
    pub output: PathBuf,
    pub quality: String,
    pub audio: bool,
    pub subtitles: bool,
    pub sub_lang: String,
    pub playlist: bool,
    pub list_formats: bool,
    pub backend: Option<OsString>,
}

pub fn validate_url(url: &str) -> Result<(), String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .ok_or("Use an http:// or https:// YouTube URL.")?;
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ![
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "www.youtu.be",
    ]
    .contains(&host.as_str())
        || url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Enter a valid YouTube or youtu.be URL.".into());
    }
    Ok(())
}

pub fn parse(args: &[String]) -> Result<Options, String> {
    let mut o = Options {
        url: String::new(),
        output: "downloads".into(),
        quality: "best".into(),
        audio: false,
        subtitles: false,
        sub_lang: "en".into(),
        playlist: false,
        list_formats: false,
        backend: None,
    };
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--subtitles" => o.subtitles = true,
            "--audio" => o.audio = true,
            "--playlist" => o.playlist = true,
            "--list-formats" => o.list_formats = true,
            "-o" | "--output" | "--quality" | "--backend" | "--sub-lang" => {
                let flag = &args[i];
                i += 1;
                let value = args
                    .get(i)
                    .filter(|v| !v.is_empty() && !v.starts_with('-'))
                    .ok_or_else(|| format!("{flag} requires a value."))?;
                match flag.as_str() {
                    "--sub-lang" => o.sub_lang = value.clone(),
                    "--quality" => o.quality = value.clone(),
                    "--backend" => o.backend = Some(value.into()),
                    _ => o.output = value.into(),
                }
            }
            arg if arg.starts_with('-') => return Err(format!("Unknown option: {arg}")),
            arg => {
                if !o.url.is_empty() {
                    return Err("Pass one URL at a time; use --playlist for playlists.".into());
                }
                o.url = arg.into();
            }
        }
        i += 1;
    }
    validate_url(&o.url)?;
    if !["best", "360", "480", "720", "1080", "1440", "2160"].contains(&o.quality.as_str()) {
        return Err("Unsupported quality. Choose 360, 480, 720, 1080, 1440, 2160, or best.".into());
    }
    if o.audio && o.subtitles {
        return Err("Choose either --audio or --subtitles.".into());
    }
    if o.sub_lang.is_empty()
        || !o
            .sub_lang
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Use a subtitle language code such as en, ja, uz, or all.".into());
    }
    if o.audio && o.quality != "best" {
        return Err("--quality applies to video; omit it with --audio.".into());
    }
    Ok(o)
}

pub fn backend_args(o: &Options) -> Vec<OsString> {
    let mut a: Vec<OsString> = [
        "--ignore-config",
        "--js-runtimes",
        "node",
        "--newline",
        "--progress",
        "--continue",
        "--no-overwrites",
        "--windows-filenames",
        "--socket-timeout",
        "30",
        "--retries",
        "3",
        "--print",
        "after_move:Saved: %(filepath)s",
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    a.push(
        if o.playlist {
            "--yes-playlist"
        } else {
            "--no-playlist"
        }
        .into(),
    );
    a.extend([
        OsString::from("--paths"),
        o.output.as_os_str().into(),
        "--output".into(),
        "%(title).180B [%(id)s].%(ext)s".into(),
    ]);
    if o.list_formats {
        a.push("--list-formats".into());
    } else if o.subtitles {
        a.extend(
            [
                "--skip-download",
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs",
                if o.sub_lang == "all" {
                    "all,-live_chat"
                } else {
                    &o.sub_lang
                },
                "--sub-format",
                "srt/vtt/best",
                "--convert-subs",
                "srt",
            ]
            .into_iter()
            .map(Into::into),
        );
    } else if o.audio {
        a.extend(
            [
                "--extract-audio",
                "--audio-format",
                "mp3",
                "--audio-quality",
                "0",
            ]
            .into_iter()
            .map(Into::into),
        );
    } else {
        let f = if o.quality == "best" {
            "bv*+ba/b".into()
        } else {
            format!("bv*[height<={}]+ba/b[height<={}]", o.quality, o.quality)
        };
        a.extend(
            [
                "--format".into(),
                f,
                "--merge-output-format".into(),
                "mkv".into(),
            ]
            .into_iter()
            .map(OsString::from),
        );
    }
    a.extend([OsString::from("--"), o.url.clone().into()]);
    a
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &[&str]) -> Vec<String> {
        s.iter().map(|v| v.to_string()).collect()
    }
    #[test]
    fn subtitles_skip_media_and_convert_to_srt() {
        let o = parse(&args(&[
            "--subtitles",
            "--sub-lang",
            "ja",
            "https://youtu.be/a",
        ]))
        .unwrap();
        let command = backend_args(&o);
        assert!(command.contains(&"--skip-download".into()));
        assert!(command.contains(&"--convert-subs".into()));
        assert!(command.contains(&"srt".into()));
        assert!(command.contains(&"ja".into()));
        assert!(!command.contains(&"--format".into()));
    }
    #[test]
    fn subtitles_reject_conflicting_audio_mode() {
        assert!(parse(&args(&["--subtitles", "--audio", "https://youtu.be/a"])).is_err());
    }
    #[test]
    fn accepts_youtube_links() {
        for u in [
            "https://youtu.be/abc",
            "https://www.youtube.com/watch?v=abc&list=xyz",
            "https://music.youtube.com/watch?v=a",
        ] {
            assert!(validate_url(u).is_ok());
        }
    }
    #[test]
    fn rejects_spoofed_hosts() {
        for u in [
            "https://youtube.com.evil.org/a",
            "https://youtube.com@evil.org/a",
            "file:///a",
            "--exec=bad",
            "https://youtu.be/a\nb",
        ] {
            assert!(validate_url(u).is_err());
        }
    }
    #[test]
    fn parses_defaults() {
        let o = parse(&args(&["https://youtu.be/a"])).unwrap();
        assert_eq!(o.quality, "best");
        assert!(!o.playlist);
        assert_eq!(o.output, PathBuf::from("downloads"));
    }
    #[test]
    fn parses_options() {
        let o = parse(&args(&[
            "--quality",
            "720",
            "-o",
            "my videos",
            "--playlist",
            "https://youtu.be/a",
        ]))
        .unwrap();
        assert_eq!(o.quality, "720");
        assert!(o.playlist);
        assert_eq!(o.output, PathBuf::from("my videos"));
    }
    #[test]
    fn rejects_invalid_arguments() {
        for a in [
            vec![],
            vec!["--quality"],
            vec!["--wat"],
            vec!["--quality", "999", "https://youtu.be/a"],
            vec!["--audio", "--quality", "720", "https://youtu.be/a"],
            vec!["https://youtu.be/a", "https://youtu.be/b"],
        ] {
            assert!(parse(&args(&a)).is_err());
        }
    }
    #[test]
    fn video_command_is_bounded_and_resumable() {
        let o = parse(&args(&["--quality", "720", "https://youtu.be/a"])).unwrap();
        let a = backend_args(&o);
        assert!(a.contains(&"bv*[height<=720]+ba/b[height<=720]".into()));
        assert!(a.contains(&"--continue".into()));
        assert!(a.contains(&"--no-playlist".into()));
        assert_eq!(a[a.len() - 2], "--");
    }
    #[test]
    fn audio_command_extracts_mp3() {
        let o = parse(&args(&["--audio", "https://youtu.be/a"])).unwrap();
        let a = backend_args(&o);
        assert!(a.contains(&"mp3".into()));
        assert!(!a.contains(&"--format".into()));
    }
    #[test]
    fn format_listing_does_not_extract() {
        let o = parse(&args(&["--list-formats", "--audio", "https://youtu.be/a"])).unwrap();
        let a = backend_args(&o);
        assert!(a.contains(&"--list-formats".into()));
        assert!(!a.contains(&"--extract-audio".into()));
    }
}
