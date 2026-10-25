use std::{
    env,
    path::PathBuf,
    process::{Command, ExitCode},
};
use yt_downloader::{HELP, backend_args, parse};

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || args == ["--help"] || args == ["-h"] {
        println!("{HELP}");
        return ExitCode::SUCCESS;
    }
    if args == ["--version"] || args == ["-V"] {
        println!("YTDownloader {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    let options = match parse(&args) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("Error: {e}\nUse --help for usage.");
            return ExitCode::from(2);
        }
    };
    let local = if cfg!(windows) {
        ".tools/venv/Scripts/yt-dlp.exe"
    } else {
        ".tools/venv/bin/yt-dlp"
    };
    let beside_exe = env::current_exe().ok().and_then(|p| {
        p.parent().map(|p| {
            p.join(if cfg!(windows) {
                "yt-dlp.exe"
            } else {
                "yt-dlp"
            })
        })
    });
    let backend = options
        .backend
        .clone()
        .or_else(|| env::var_os("YTDLP_PATH"))
        .unwrap_or_else(|| {
            if PathBuf::from(local).is_file() {
                local.into()
            } else if let Some(path) = beside_exe.filter(|p| p.is_file()) {
                path.into_os_string()
            } else {
                "yt-dlp".into()
            }
        });
    if !options.list_formats
        && let Err(e) = std::fs::create_dir_all(&options.output)
    {
        eprintln!("Error: Cannot create output folder: {e}");
        return ExitCode::FAILURE;
    }
    println!(
        "{}",
        if options.list_formats {
            "Loading available formats…"
        } else {
            "Starting download…"
        }
    );
    match Command::new(backend).args(backend_args(&options)).status() {
        Ok(status) if status.success() => {
            println!(
                "{}",
                if options.list_formats {
                    "Format listing complete."
                } else {
                    "Download complete."
                }
            );
            ExitCode::SUCCESS
        }
        Ok(status) => {
            eprintln!(
                "Error: yt-dlp exited with {status}. Partial downloads are preserved; rerun to resume. Check the provider message above."
            );
            ExitCode::FAILURE
        }
        Err(e) => {
            eprintln!(
                "Unavailable: Cannot start yt-dlp: {e}\nRun scripts/setup.ps1, install yt-dlp on PATH, or pass --backend PATH."
            );
            ExitCode::FAILURE
        }
    }
}
