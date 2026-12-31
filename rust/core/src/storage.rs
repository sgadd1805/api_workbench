//! The page's data, db.json (main/storage.js). This version has a folder of its own: at the first start it copies the
//! Electron app's data and from then on never touches that app's folder, so trying it can't harm anything there.
//! Nothing else writes to the folder (a lock keeps out a second copy), so there is no merging as in main/storage.js.
use crate::{files::replace, secrets::Vault};
use serde_json::{Value, json};
use std::{fs, path::{Path, PathBuf}, sync::{Mutex, atomic::{AtomicBool, Ordering}}};

pub struct Storage { file: PathBuf, vault: Vault, encrypt: Mutex<bool>, loaded: AtomicBool }

/// Copies what this version can read from the Electron app's folder, unless there's data here already.
pub fn import(from: &Path, to: &Path) -> std::io::Result<bool> {
    if to.join("db.json").exists() || !from.join("db.json").exists() { return Ok(false); }
    for name in ["history.json", "timings.json", "db.json"] { // db.json last: with it the copy counts as made
        if let Ok(data) = fs::read(from.join(name)) { replace(&to.join(name), &data)?; }
    }
    Ok(true)
}

fn wants(db: &Value) -> bool { db["settings"]["encryptSecrets"] != false }

impl Storage {
    pub fn new(file: PathBuf, vault: Vault) -> Self { Storage { file, vault, encrypt: Mutex::new(true), loaded: AtomicBool::new(false) } }

    pub fn load(&self) -> Result<Value, String> {
        let data = self.read()?;
        self.loaded.store(true, Ordering::Release);
        Ok(data)
    }

    fn read(&self) -> Result<Value, String> {
        let text = match fs::read(&self.file) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})), // a first start
            Err(e) => return Err(format!("{}: {e}", self.file.display())),
        };
        let mut data: Value = match serde_json::from_slice(&text) {
            Ok(v) => v,
            // Starting empty would replace it at the next save: what's there is set aside first.
            Err(_) => { fs::rename(&self.file, self.file.with_extension("damaged.json")).map_err(|e| e.to_string())?; return Ok(json!({})); }
        };
        if data["db"].is_object() {
            *self.encrypt.lock().unwrap() = wants(&data["db"]);
            let failed = self.vault.open(&mut data["db"]);
            if failed > 0 {
                data["secretsUnreadable"] = json!(failed);
                // The next save has them empty, and the system's key store may only have been locked: the file is kept aside.
                let aside = self.file.with_extension("unreadable-secrets.json");
                if !aside.exists() { replace(&aside, &text).map_err(|e| e.to_string())?; }
            }
        }
        Ok(data)
    }

    pub fn save(&self, mut db: Value) -> Result<(), String> {
        // A page that couldn't get the data has empty projects, which mustn't replace the real ones.
        if !self.loaded.load(Ordering::Acquire) { return Err("Not saved: the data couldn't be opened".into()); }
        if !db["projects"].is_array() { return Err("Refused to save data without projects".into()); }
        let mut encrypt = self.encrypt.lock().unwrap(); // held, so two saves can't overtake each other
        *encrypt = wants(&db);
        if *encrypt && self.vault.available() { self.vault.seal(&mut db)?; }
        replace(&self.file, json!({ "db": db }).to_string().as_bytes()).map_err(|e| format!("{}: {e}", self.file.display()))
    }

    pub fn status(&self) -> Value {
        let (on, available) = (*self.encrypt.lock().unwrap(), self.vault.available());
        json!({ "available": available, "backend": self.vault.backend, "enabled": on, "active": on && available })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_once_and_leaves_the_original_alone() {
        let dir = std::env::temp_dir().join(format!("aw-storage-{}", std::process::id()));
        let (old, new) = (dir.join("old"), dir.join("new"));
        fs::create_dir_all(&old).unwrap();
        let original = json!({ "db": { "projects": [{ "name": "P", "auth": { "token": { "$secret": "djEwAAAA" } }, "cookies": "c=1" }], "settings": {} } }).to_string();
        fs::write(old.join("db.json"), &original).unwrap();
        assert!(import(&old, &new).unwrap());
        assert!(!import(&old, &new).unwrap());

        let s = Storage::new(new.join("db.json"), Vault::with_key(&[1; 32]));
        assert!(s.save(json!({ "projects": [] })).is_err());
        let data = s.load().unwrap();
        assert!(new.join("db.unreadable-secrets.json").exists());
        assert_eq!(data["secretsUnreadable"], 1);
        s.save(data["db"].clone()).unwrap();
        let on_disk = fs::read_to_string(new.join("db.json")).unwrap();
        assert!(on_disk.contains("$secret") && !on_disk.contains("c=1"));
        assert_eq!(s.load().unwrap()["db"]["projects"][0]["cookies"], "c=1");
        assert_eq!(fs::read_to_string(old.join("db.json")).unwrap(), original);
        assert!(s.save(json!({})).is_err());

        fs::write(new.join("db.json"), "{ half").unwrap();
        assert_eq!(s.load().unwrap(), json!({}));
        assert_eq!(fs::read_to_string(new.join("db.damaged.json")).unwrap(), "{ half");
        fs::remove_dir_all(dir).unwrap();
    }
}
