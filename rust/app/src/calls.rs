//! What the pages ask for: one command for every channel of preload.js. Channels without an answer here say that they
//! aren't in this version yet.
use crate::{Backend, menu, windows};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}, time::UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tauri_plugin_opener::OpenerExt;
use workbench_core::{files, http};

const MAX_BYTES: u64 = 50 * 1024 * 1024;

type Answer = Result<Value, String>;
fn text(e: impl std::fmt::Display) -> String { e.to_string() }

#[tauri::command]
pub async fn call(app: AppHandle, window: WebviewWindow, channel: String, arg: Value) -> Answer {
    match channel.as_str() {
        "do-fetch" => Ok(http::fetch(arg).await),
        "cancel-fetch" => { http::cancel(&arg); Ok(json!(true)) }
        // Files, dialogs and the key store wait for the disk or the person: not on the threads that requests run on.
        _ => tauri::async_runtime::spawn_blocking(move || answer(&app, &window, &channel, arg)).await.map_err(text)?,
    }
}

fn answer(app: &AppHandle, window: &WebviewWindow, channel: &str, mut arg: Value) -> Answer {
    let backend = app.state::<Backend>();
    let main_only = || if window.label() == "main" { Ok(()) } else { Err(format!("Refused {channel}: only for the main window")) };
    let done = Ok(json!(true));
    match channel {
        "storage-get" => return backend.storage().load(),
        "storage-set" => { main_only()?; backend.storage().save(arg["db"].take())?; }
        "storage-sync" => {} // nothing else writes to this version's folder
        "secrets-status" => return Ok(backend.storage().status()),
        "history-load" => return Ok(backend.history.list()),
        "history-append" => backend.history.append(arg)?,
        "history-delete" => backend.history.remove(&arg),
        "history-clear" => backend.history.clear(),
        "timings-load" => return Ok(backend.timings.all()),
        "timings-append" => return Ok(json!(backend.timings.append(arg["reqId"].as_str().unwrap_or(""), &arg["sample"]))),
        "timings-clear" => backend.timings.clear(arg.as_str()),

        "menu-set" => menu::set(app, arg).map_err(text)?,
        "zoom" => window.set_zoom(arg.as_f64().unwrap_or(1.0).clamp(0.5, 2.0)).map_err(text)?,
        "window-do" => return window_do(app, arg.as_str().unwrap_or("")),
        "close-now" => { main_only()?; app.exit(0); }
        "open-tools-window" => windows::open_tools(app).map_err(text)?,
        "tools-send" => {
            if !windows::tell(app, "tools", "tools-send", arg) { return Ok(json!({ "target": "panel" })); }
            windows::focus(app, "tools");
            return Ok(json!({ "target": "window" }));
        }
        "tools-dock" => { close(app, "tools"); windows::tell(app, "main", "shortcut", json!("dock-tools")); windows::focus(app, "main"); }
        "open-notes-window" => windows::open_notes(app).map_err(text)?,
        "notes-to-main" => { windows::tell(app, "main", "notes-msg", arg); }
        "notes-to-window" => return Ok(json!(windows::tell(app, "notes", "notes-msg", arg))),
        "notes-dock" => { windows::tell(app, "main", "notes-msg", json!({ "type": "dock" })); close(app, "notes"); windows::focus(app, "main"); }

        "pick-folder" => return Ok(chosen(app.dialog().file().blocking_pick_folder())),
        "compare-folders" => return Ok(files::compare_folders(arg["pathA"].as_str().unwrap_or(""), arg["pathB"].as_str().unwrap_or(""))),
        "pick-file" => return Ok(pick_file(app, &arg)),
        "pick-save" => return Ok(chosen(save_dialog(app, arg.as_str().unwrap_or("")).blocking_save_file())),
        "open-text-file" => return Ok(open_text(app, &arg)),
        "save-text-file" => return Ok(save_text(app, &arg)),
        "read-text-file" => return Ok(read_config(arg.as_str().unwrap_or(""))),
        "open-in-default-app" => return Ok(open_in_default_app(app, &arg).unwrap_or_else(|e| json!({ "ok": false, "error": e }))),
        "open-folders" => return Ok(json!([])),
        _ => return Err(format!("This isn't in the Rust version yet ({channel})")),
    }
    done
}

fn close(app: &AppHandle, label: &str) { if let Some(w) = windows::get(app, label) { let _ = w.close(); } }

fn window_do(app: &AppHandle, what: &str) -> Answer {
    let Some(w) = windows::get(app, "main") else { return Ok(json!(false)) };
    let full = w.is_fullscreen().map_err(text)?;
    match what {
        "fullscreen" => w.set_fullscreen(!full).map_err(text)?,
        "fullscreen-on" => w.set_fullscreen(true).map_err(text)?,
        "fullscreen-off" => w.set_fullscreen(false).map_err(text)?,
        "devtools" => if w.is_devtools_open() { w.close_devtools() } else { w.open_devtools() },
        "close" | "quit" => windows::close(app),
        "about" => app.dialog().message(format!("Version {}, on Rust\nTauri {}\n{} {}", env!("CARGO_PKG_VERSION"), tauri::VERSION, std::env::consts::OS, std::env::consts::ARCH)).title("About API Workbench").show(|_| {}),
        _ => {}
    }
    Ok(json!(match what { "fullscreen" => !full, "fullscreen-on" => true, "fullscreen-off" => false, _ => full }))
}

// ---- dialogs (main/files.js)
fn path(p: Option<FilePath>) -> Option<PathBuf> { p.and_then(|p| p.into_path().ok()) }
fn chosen(p: Option<FilePath>) -> Value { path(p).map_or(Value::Null, |p| json!(p.to_string_lossy())) }

/// Begins with the suggested name, in its folder when it has one, and offers files of its kind.
fn save_dialog(app: &AppHandle, suggested: &str) -> FileDialogBuilder<tauri::Wry> {
    let p = Path::new(suggested);
    let mut d = app.dialog().file();
    if let Some(name) = p.file_name() { d = d.set_file_name(name.to_string_lossy()); }
    if let Some(dir) = p.parent().filter(|d| d.is_dir()) { d = d.set_directory(dir); }
    if let Some(ext) = p.extension().map(|e| e.to_string_lossy().to_lowercase()) { d = d.add_filter(ext.to_uppercase(), &[&ext]); }
    d.add_filter("All files", &["*"])
}

fn strings(v: &Value) -> Vec<&str> { v.as_array().into_iter().flatten().filter_map(Value::as_str).collect() }

fn pick_file(app: &AppHandle, arg: &Value) -> Value {
    let mut d = app.dialog().file();
    if let Some(t) = arg["title"].as_str() { d = d.set_title(t); }
    if let Some(from) = arg["from"].as_str().filter(|f| !f.is_empty()) {
        let start = match from.strip_prefix('~') {
            Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => app.path().home_dir().unwrap_or_default().join(rest.trim_start_matches(['/', '\\'])),
            _ => PathBuf::from(from),
        };
        if start.is_dir() { d = d.set_directory(start); } else if let Some(dir) = start.parent().filter(|d| d.is_dir()) { d = d.set_directory(dir); }
    }
    match arg["filters"].as_array() {
        Some(filters) => for f in filters { d = d.add_filter(f["name"].as_str().unwrap_or(""), &strings(&f["extensions"])); },
        None => d = d.add_filter("All files", &["*"]),
    }
    if arg["many"] == true {
        return d.blocking_pick_files().map_or(Value::Null, |all| all.into_iter().map(|p| chosen(Some(p))).collect());
    }
    chosen(d.blocking_pick_file())
}

fn read_limited(file: &Path) -> Result<String, String> {
    if fs::metadata(file).map_err(text)?.len() > MAX_BYTES { return Err("File is larger than 50 MB".into()); }
    Ok(String::from_utf8_lossy(&fs::read(file).map_err(text)?).into_owned())
}

fn open_text(app: &AppHandle, arg: &Value) -> Value {
    let mut kinds = strings(arg);
    if kinds.is_empty() { kinds.push("json"); }
    let name = kinds.iter().map(|k| k.to_uppercase()).collect::<Vec<_>>().join(", ");
    let Some(file) = path(app.dialog().file().add_filter(name, &kinds).add_filter("All files", &["*"]).blocking_pick_file()) else { return json!({ "ok": false, "canceled": true }) };
    match read_limited(&file) { Ok(content) => json!({ "ok": true, "filePath": file.to_string_lossy(), "content": content }), Err(e) => json!({ "ok": false, "error": e }) }
}

fn content(arg: &Value) -> Result<Vec<u8>, String> {
    match arg["base64"].as_str() { Some(b) => STANDARD.decode(b).map_err(text), None => Ok(arg["content"].as_str().unwrap_or("").into()) }
}

fn save_text(app: &AppHandle, arg: &Value) -> Value {
    let Some(file) = path(save_dialog(app, arg["defaultName"].as_str().unwrap_or("")).blocking_save_file()) else { return json!({ "ok": false, "canceled": true }) };
    match content(arg).and_then(|data| fs::write(&file, data).map_err(text)) { Ok(()) => json!({ "ok": true, "filePath": file.to_string_lossy() }), Err(e) => json!({ "ok": false, "error": e }) }
}

/// A project's api-client.json by its path, and no other file.
fn read_config(file: &str) -> Value {
    let p = Path::new(file);
    if p.file_name().is_none_or(|n| n != "api-client.json") { return json!({ "ok": false, "error": "Only api-client.json can be read this way" }); }
    match fs::metadata(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({ "ok": true, "exists": false }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
        Ok(st) => {
            let at = st.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
            read_limited(p).map_or_else(|e| json!({ "ok": false, "error": e }), |content| json!({ "ok": true, "exists": true, "content": content, "mtimeMs": at }))
        }
    }
}

/// Only documents and images: a response must never be opened as something that runs.
fn open_in_default_app(app: &AppHandle, arg: &Value) -> Answer {
    let name = Path::new(arg["name"].as_str().unwrap_or("")).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "html", "txt", "json", "xml", "csv"].contains(&ext.as_str()) {
        return Err(format!("Won't open .{} files directly — use Save… instead", if ext.is_empty() { "(none)" } else { &ext }));
    }
    let stamp = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map_err(text)?.as_nanos();
    let dir = std::env::temp_dir().join(format!("api-workbench-{stamp:x}"));
    let mut make = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
    make.create(&dir).map_err(text)?;
    let file = dir.join(name);
    fs::write(&file, content(arg)?).map_err(text)?;
    app.opener().open_path(file.to_string_lossy(), None::<&str>).map_err(text)?;
    Ok(json!({ "ok": true, "filePath": file.to_string_lossy() }))
}
