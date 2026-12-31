//! The windows: the main one, and Tools and Notes when they're popped out (main/windows.js).
use serde_json::{Value, json};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, webview::NewWindowResponse};
use tauri_plugin_opener::OpenerExt;

const PRELOAD: &str = include_str!("../../../preload.js");
const BRIDGE: &str = include_str!("bridge.js");

fn own(url: &Url) -> bool { url.scheme() == "tauri" || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost")) || url.as_str() == "about:blank" }

fn outside(app: &AppHandle, url: &Url) { if matches!(url.scheme(), "http" | "https") { let _ = app.opener().open_url(url.as_str(), None::<&str>); } }

fn open(app: &AppHandle, label: &str, title: &str, size: (f64, f64)) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(label) { return w.set_focus(); }
    let page = if label == "main" { "index.html".to_string() } else { format!("{label}.html") };
    let (nav, new) = (app.clone(), app.clone());
    // These windows get everything the app can do, so they never leave its own pages: links open in the browser.
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(title).inner_size(size.0, size.1)
        .initialization_script(BRIDGE.replace("PRELOAD })", &format!("{PRELOAD}\n}})")).as_str())
        .on_navigation(move |url| { let ok = own(url); if !ok { outside(&nav, url); } ok })
        .on_new_window(move |url, _| { outside(&new, &url); NewWindowResponse::Deny })
        .disable_drag_drop_handler() // the pages take dropped files themselves
        .build()?;
    Ok(())
}

pub fn open_main(app: &AppHandle) -> tauri::Result<()> { open(app, "main", "API Workbench on Rust", (1320.0, 880.0)) }
pub fn open_tools(app: &AppHandle) -> tauri::Result<()> { open(app, "tools", "Tools", (860.0, 700.0)) }
pub fn open_notes(app: &AppHandle) -> tauri::Result<()> { open(app, "notes", "Notes", (820.0, 640.0)) }

pub fn get(app: &AppHandle, label: &str) -> Option<WebviewWindow> { app.get_webview_window(label) }
pub fn focus(app: &AppHandle, label: &str) { if let Some(w) = get(app, label) { let _ = w.unminimize(); let _ = w.set_focus(); } }

/// Sends an event to a window's page. → whether the window is there
pub fn tell(app: &AppHandle, label: &str, channel: &str, payload: Value) -> bool {
    get(app, label).is_some_and(|w| w.eval(format!("window.__workbench?.event({}, {payload})", json!(channel))).is_ok())
}

pub fn event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match (window.label(), event) {
        ("main", WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            close(app);
        }
        ("notes", WindowEvent::Destroyed) => { tell(app, "main", "notes-msg", json!({ "type": "window-closed" })); }
        _ => {}
    }
}

/// Closes the app once the page has saved. A page that doesn't answer is given three seconds.
pub fn close(app: &AppHandle) {
    if let Some(w) = get(app, "main") { let _ = w.eval("window.__workbench?.closing()"); }
    let app = app.clone();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(3)); app.exit(0); });
}
