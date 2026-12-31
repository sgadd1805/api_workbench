//! Which values in db.json are secrets (main/secrets.js), and sealing them on disk (main/vault.js).
//! Electron's safeStorage can't be used from here, so the key is this app's own: 32 random bytes in the Windows
//! Credential Manager, the macOS Keychain or the Linux Secret Service, for AES-256-GCM. Without such a store secrets
//! stay plain in a file only this user can read, as in the Electron app.
use aes_gcm::{Aes256Gcm, KeyInit, aead::Aead};
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

/// Whether a field's or header's name says that it holds a credential.
pub fn is_secret_name(name: &str) -> bool {
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(
        r"(^(key|sig)$|password|passwd|passphrase|secret|apikey|(access|private|encryption|signing|master|account|subscription)\.?key|credential|(token|pass|pwd|otp|cookie|sessionid|sid|signature|authorization)s?$)").unwrap());
    NAME.is_match(&name.to_lowercase().replace(['-', '_', ' '], ""))
}

fn field(obj: Option<&mut Value>, key: &str, f: &mut dyn FnMut(&mut Value)) { if let Some(v) = obj.and_then(|o| o.get_mut(key)) { f(v); } }
fn each<'a>(obj: &'a mut Value, key: &str) -> impl Iterator<Item = &'a mut Value> { obj.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten() }

/// Every place in db.json that holds a secret, as walk() in main/secrets.js.
fn walk(db: &mut Value, f: &mut dyn FnMut(&mut Value)) {
    fn auth(owner: &mut Value, f: &mut dyn FnMut(&mut Value)) {
        let Some(a) = owner.get_mut("auth").filter(|a| a.is_object()) else { return };
        field(Some(a), "token", f);
        field(Some(a), "pass", f);
        if a.get("type").and_then(Value::as_str) == Some("aws") { field(Some(a), "user", f); }
    }
    field(db.pointer_mut("/settings/mcp"), "token", f);
    for t in each(db, "tokenSources") { field(t.get_mut("oauth"), "clientSecret", f); }
    let mut project = |p: &mut Value| {
        auth(p, f);
        field(Some(p), "cookies", f);
        for folder in each(p, "folders") { auth(folder, f); for r in each(folder, "requests") { auth(r, f); } }
        for r in each(p, "requests") { auth(r, f); }
        for e in each(p, "envs") {
            field(e.get_mut("network"), "passphrase", f);
            for v in each(e, "vars") { if v.get("secret").and_then(Value::as_bool) == Some(true) { field(Some(v), "v", f); } }
        }
        for d in each(p, "databases") { field(Some(d), "password", f); }
        for c in each(p, "cookieJar") { field(Some(c), "value", f); }
        field(p.get_mut("aws"), "proxy", f);
    };
    for p in each(db, "projects") { project(p); }
    if let Some(g) = db.get_mut("general").filter(|g| g.is_object()) { project(g); }
}

pub struct Vault { cipher: Option<Aes256Gcm>, pub backend: &'static str }

const BACKEND: &str = if cfg!(windows) { "Windows Credential Manager" } else if cfg!(target_os = "macos") { "macOS Keychain" } else { "Secret Service" };

impl Vault {
    /// The key in the system's store, made the first time. Only a store that says there is none gets a new one:
    /// replacing a key that couldn't be read just now would lose every sealed secret.
    pub fn system(service: &str) -> Vault {
        let key = || -> Option<Vec<u8>> {
            let entry = keyring::Entry::new(service, "data key").ok()?;
            match entry.get_secret() {
                Ok(k) if k.len() == 32 => Some(k),
                Err(keyring::Error::NoEntry) => {
                    let k: [u8; 32] = rand::random();
                    entry.set_secret(&k).ok()?;
                    entry.get_secret().ok().filter(|back| back == &k)
                }
                _ => None,
            }
        };
        key().map_or(Vault::none(), |k| Vault::with_key(&k))
    }
    pub fn with_key(key: &[u8]) -> Vault { Vault { cipher: Aes256Gcm::new_from_slice(key).ok(), backend: BACKEND } }
    pub fn none() -> Vault { Vault { cipher: None, backend: "" } }
    pub fn available(&self) -> bool { self.cipher.is_some() }

    fn encrypt(&self, text: &str) -> Option<String> {
        let nonce: [u8; 12] = rand::random();
        let sealed = self.cipher.as_ref()?.encrypt(&nonce.into(), text.as_bytes()).ok()?;
        Some(STANDARD.encode([b"awr1", &nonce[..], &sealed].concat()))
    }
    fn decrypt(&self, text: &str) -> Option<String> {
        let data = STANDARD.decode(text).ok()?;
        let data = data.strip_prefix(b"awr1")?;
        let (nonce, sealed) = data.split_at_checked(12)?;
        let nonce: [u8; 12] = nonce.try_into().ok()?;
        String::from_utf8(self.cipher.as_ref()?.decrypt(&nonce.into(), sealed).ok()?).ok()
    }

    /// Fails rather than leave a secret plain that should have been sealed.
    pub fn seal(&self, db: &mut Value) -> Result<(), String> {
        let mut failed = false;
        walk(db, &mut |v| if let Some(s) = v.as_str().filter(|s| !s.is_empty()) {
            match self.encrypt(s) { Some(c) => *v = json!({ "$secret": c }), None => failed = true }
        });
        if failed { Err("The secrets couldn't be encrypted, so nothing was saved".into()) } else { Ok(()) }
    }
    /// Opens sealed values in place; one that can't be opened becomes "". → how many couldn't
    pub fn open(&self, db: &mut Value) -> usize {
        let mut failed = 0;
        walk(db, &mut |v| if let Some(c) = v.get("$secret").and_then(Value::as_str) {
            let text = self.decrypt(c);
            if text.is_none() { failed += 1; }
            *v = Value::String(text.unwrap_or_default());
        });
        failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seals_every_secret_and_opens_it_again() {
        let db = json!({
            "settings": { "mcp": { "token": "s1" } }, "tokenSources": [{ "oauth": { "clientSecret": "s2" } }],
            "projects": [{ "name": "P", "auth": { "type": "aws", "user": "s3", "pass": "s4" }, "cookies": "s5",
                "folders": [{ "auth": { "token": "s6" }, "requests": [{ "auth": { "pass": "s7" } }] }], "requests": [{ "auth": { "type": "basic", "user": "me", "pass": "s8" } }],
                "envs": [{ "network": { "passphrase": "s9" }, "vars": [{ "k": "a", "v": "s10", "secret": true }, { "k": "b", "v": "plain" }] }],
                "databases": [{ "password": "s11" }], "cookieJar": [{ "value": "s12" }], "aws": { "proxy": "s13" } }],
            "general": { "auth": { "token": "s14" } } });
        let vault = Vault::with_key(&[7; 32]);
        let mut sealed = db.clone();
        vault.seal(&mut sealed).unwrap();
        let text = sealed.to_string();
        assert_eq!(text.matches("$secret").count(), 14);
        assert!(!Regex::new(r#""s\d+""#).unwrap().is_match(&text));
        assert!(text.contains("plain") && text.contains("\"me\""));
        let mut opened = sealed.clone();
        assert_eq!(vault.open(&mut opened), 0);
        assert_eq!(opened, db);
        assert_eq!(Vault::with_key(&[8; 32]).open(&mut sealed), 14);
        assert_eq!(sealed["projects"][0]["cookies"], "");
    }

    #[test]
    fn names_that_say_secret() {
        for n in ["client_secret", "X-Api-Key", "csrfToken", "sig", "Authorization"] { assert!(is_secret_name(n), "{n}"); }
        for n in ["monkey", "Accept", "tokenizer"] { assert!(!is_secret_name(n), "{n}"); }
    }
}
