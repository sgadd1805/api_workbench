//! The menu bar (main/menu.js). The page says what is in it and runs what is chosen; here it's only built.
use crate::{Backend, windows};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Wry, menu::{CheckMenuItemBuilder, IsMenuItem, Menu, MenuEvent, MenuItemBuilder, PredefinedMenuItem, Submenu}};

type Item = Box<dyn IsMenuItem<Wry>>;

fn item(app: &AppHandle, x: &Value) -> tauri::Result<Item> {
    let label = x["label"].as_str().unwrap_or("");
    if x["sep"].as_bool() == Some(true) { return Ok(Box::new(PredefinedMenuItem::separator(app)?)); }
    if let Some(items) = x["items"].as_array() { return Ok(Box::new(submenu(app, label, items)?)); }
    // What the system has to do itself.
    match x["role"].as_str() {
        Some("cut") => return Ok(Box::new(PredefinedMenuItem::cut(app, Some(label))?)),
        Some("copy") => return Ok(Box::new(PredefinedMenuItem::copy(app, Some(label))?)),
        Some("paste") => return Ok(Box::new(PredefinedMenuItem::paste(app, Some(label))?)),
        _ => {}
    }
    // The page handles the keys itself, so they aren't given to the menu, which would take them away from it.
    let (id, on) = (x["id"].as_str().unwrap_or(""), x["enabled"] != false);
    Ok(match x["checked"].as_bool() {
        Some(checked) => Box::new(CheckMenuItemBuilder::with_id(id, label).enabled(on).checked(checked).build(app)?),
        None => Box::new(MenuItemBuilder::with_id(id, label).enabled(on).build(app)?),
    })
}

fn submenu(app: &AppHandle, label: &str, items: &[Value]) -> tauri::Result<Submenu<Wry>> {
    let items = items.iter().map(|x| item(app, x)).collect::<tauri::Result<Vec<_>>>()?;
    Submenu::with_items(app, label, true, &items.iter().map(|x| x.as_ref()).collect::<Vec<_>>())
}

/// Before the page has said what it wants: enough to copy, paste and quit.
pub fn start(app: &AppHandle) -> tauri::Result<()> {
    if cfg!(target_os = "macos") { app.set_menu(Menu::default(app)?)?; }
    Ok(())
}

pub fn set(app: &AppHandle, menus: Value) -> tauri::Result<()> {
    let backend = app.state::<Backend>();
    let mut shown = backend.menu.lock().unwrap();
    if shown.as_ref() == Some(&menus) { return Ok(()); } // so an open menu isn't taken away
    let mut all: Vec<Item> = Vec::new();
    #[cfg(target_os = "macos")]
    all.push(Box::new(Submenu::with_items(app, "API Workbench", true, &[
        &PredefinedMenuItem::hide(app, None)?, &PredefinedMenuItem::hide_others(app, None)?, &PredefinedMenuItem::separator(app)?,
        &MenuItemBuilder::with_id("app-quit", "Quit API Workbench").accelerator("Cmd+Q").build(app)?])?));
    for x in menus.as_array().into_iter().flatten() { all.push(item(app, x)?); }
    let menu = Menu::with_items(app, &all.iter().map(|x| x.as_ref()).collect::<Vec<_>>())?;
    if cfg!(target_os = "macos") { app.set_menu(menu)?; } else if let Some(w) = windows::get(app, "main") { w.set_menu(menu)?; }
    *shown = Some(menus);
    Ok(())
}

pub fn chosen(app: &AppHandle, event: MenuEvent) {
    if event.id() == "app-quit" { return windows::close(app); }
    windows::focus(app, "main");
    windows::tell(app, "main", "menu-run", json!(event.id().as_ref()));
}
