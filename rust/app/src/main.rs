//! API Workbench on Rust. The windows show the Electron app's own pages in the system's web view (Tauri); what those
//! ask for through window.electronAPI arrives in calls.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod calls;
mod menu;
mod windows;

use std::{fs, path::PathBuf, sync::{Mutex, OnceLock}};
use tauri::Manager;
use workbench_core::{records::{History, Timings}, secrets::Vault, storage::{self, Storage}};

pub struct Backend {
    dir: PathBuf,
    storage: OnceLock<Storage>,
    pub history: History,
    pub timings: Timings,
    pub menu: Mutex<Option<serde_json::Value>>,
    _lock: fs::File,
}

impl Backend {
    /// Opened by the page's first call rather than at the start: the system's key store can take a moment.
    pub fn storage(&self) -> &Storage {
        self.storage.get_or_init(|| Storage::new(self.dir.join("db.json"), Vault::system("API Workbench Rust")))
    }
}

fn open(config: PathBuf) -> Result<Backend, String> {
    let dir = config.join("api-workbench-rust");
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let lock = fs::File::create(dir.join("lock")).map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|_| "API Workbench on Rust is already open".to_string())?;
    storage::import(&config.join("api-workbench"), &dir).map_err(|e| format!("The desktop app's data couldn't be copied: {e}"))?;
    Ok(Backend {
        history: History::open(dir.join("history.json")), timings: Timings::open(dir.join("timings.json")),
        storage: OnceLock::new(), menu: Mutex::new(None), dir, _lock: lock,
    })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![calls::call])
        .setup(|app| {
            match open(app.path().config_dir()?) {
                Ok(backend) => { app.manage(backend); }
                Err(e) => { eprintln!("{e}"); std::process::exit(1); }
            }
            menu::start(app.handle())?;
            windows::open_main(app.handle())?;
            Ok(())
        })
        .on_menu_event(menu::chosen)
        .on_window_event(windows::event)
        .build(tauri::generate_context!())
        .expect("the app starts")
        .run(|app, event| if let tauri::RunEvent::Exit = event {
            let backend = app.state::<Backend>();
            backend.history.flush();
            backend.timings.flush();
        });
}
