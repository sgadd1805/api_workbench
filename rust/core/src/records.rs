//! History (main/history.js) and response times (main/timings.js). Entries arrive with their secrets already taken
//! out: the page does that with the Electron app's own main/secrets.js (app/bridge.js).
use crate::files::replace;
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::{Arc, Mutex}, time::Duration};

const MAX_ENTRIES: usize = 200;
const MAX_PER_REQUEST: usize = 300;

/// A JSON file kept in memory and written half a second after a change, since a run sends many requests in a row.
#[derive(Clone)]
struct Kept { file: PathBuf, state: Arc<Mutex<(Value, bool)>> }

impl Kept {
    fn open(file: PathBuf, empty: Value) -> Kept {
        let read = fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
        let data = read.filter(|v| v.is_array() == empty.is_array() && v.is_object() == empty.is_object()).unwrap_or(empty);
        Kept { file, state: Arc::new(Mutex::new((data, false))) }
    }
    fn get(&self) -> Value { self.state.lock().unwrap().0.clone() }
    fn change(&self, f: impl FnOnce(&mut Value)) {
        let mut state = self.state.lock().unwrap();
        f(&mut state.0);
        if !std::mem::replace(&mut state.1, true) {
            let me = self.clone();
            std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(500)); me.flush(); });
        }
    }
    fn flush(&self) {
        let mut state = self.state.lock().unwrap();
        if !state.1 { return; }
        match replace(&self.file, state.0.to_string().as_bytes()) {
            Ok(()) => state.1 = false,
            Err(e) => { state.1 = false; eprintln!("{}: {e}", self.file.display()); }
        }
    }
}

pub struct History(Kept);
impl History {
    pub fn open(file: PathBuf) -> Self { History(Kept::open(file, json!([]))) }
    pub fn list(&self) -> Value { self.0.get() }
    pub fn append(&self, entry: Value) -> Result<(), String> {
        if entry["redacted"] != true { return Err("Refused a history entry whose secrets weren't taken out".into()); }
        self.0.change(|all| if let Some(list) = all.as_array_mut() { list.insert(0, entry); list.truncate(MAX_ENTRIES); });
        Ok(())
    }
    pub fn remove(&self, id: &Value) { self.0.change(|all| if let Some(list) = all.as_array_mut() { list.retain(|e| &e["id"] != id); }); }
    pub fn clear(&self) { self.0.change(|all| *all = json!([])); }
    pub fn flush(&self) { self.0.flush(); }
}

pub struct Timings(Kept);
impl Timings {
    pub fn open(file: PathBuf) -> Self { Timings(Kept::open(file, json!({}))) }
    pub fn all(&self) -> Value { self.0.get() }
    /// sample: [at, ms, status, envId | null]
    pub fn append(&self, id: &str, sample: &Value) -> bool {
        let Some(s) = sample.as_array().filter(|s| !id.is_empty() && s.get(1).is_some_and(Value::is_number)) else { return false };
        let s: Vec<Value> = s.iter().take(4).cloned().collect();
        self.0.change(|all| {
            let list = &mut all[id];
            if !list.is_array() { *list = json!([]); }
            if let Some(list) = list.as_array_mut() { list.push(json!(s)); if list.len() > MAX_PER_REQUEST { list.drain(..list.len() - MAX_PER_REQUEST); } }
        });
        true
    }
    /// An emptied request stays as [] so the page doesn't fill it from History again.
    pub fn clear(&self, id: Option<&str>) { self.0.change(|all| match id { Some(id) => all[id] = json!([]), None => *all = json!({}) }); }
    pub fn flush(&self) { self.0.flush(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_the_newest_and_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("aw-records-{}", std::process::id()));
        let h = History::open(dir.join("history.json"));
        assert!(h.append(json!({ "id": "x" })).is_err());
        for i in 0..205 { h.append(json!({ "id": i, "redacted": true })).unwrap(); }
        h.remove(&json!(204));
        h.flush();
        let again = History::open(dir.join("history.json")).list();
        assert_eq!((again.as_array().unwrap().len(), &again[0]["id"]), (199, &json!(203)));
        let t = Timings::open(dir.join("timings.json"));
        for i in 0..301 { assert!(t.append("r", &json!([i, 5, 200, null, "extra"]))); }
        assert!(!t.append("r", &json!([1])));
        assert_eq!(t.all()["r"][0], json!([1, 5, 200, null]));
        t.clear(Some("r"));
        assert_eq!(t.all(), json!({ "r": [] }));
        fs::remove_dir_all(dir).unwrap();
    }
}
