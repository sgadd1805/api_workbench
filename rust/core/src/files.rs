//! Data files (main/fsutil.js) and the folder compare of the Tools window (main/folders.js).
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, io::{self, Write}, path::{Path, PathBuf}, time::Duration};

/// Writes a temp file and renames it over the old one, so a crash can't leave half a file. On Windows the rename can
/// fail for a moment while antivirus or the search indexer has the old file open. Only this user can read the file.
pub fn replace(file: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(dir) = file.parent() { fs::create_dir_all(dir)?; }
    let mut name = file.as_os_str().to_owned();
    name.push(".tmp");
    let tmp = PathBuf::from(name);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut f = options.open(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    drop(f);
    for attempt in 1.. {
        match fs::rename(&tmp, file) {
            Err(e) if cfg!(windows) && attempt < 8 && matches!(e.kind(), io::ErrorKind::PermissionDenied | io::ErrorKind::ResourceBusy) => std::thread::sleep(Duration::from_millis(20 * attempt)),
            r => return r,
        }
    }
    unreachable!()
}

fn walk(dir: &Path, base: &str, out: &mut BTreeMap<String, PathBuf>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let rel = if base.is_empty() { name.clone() } else { format!("{base}/{name}") };
        match e.file_type() {
            Ok(t) if t.is_dir() && name != "node_modules" && name != ".git" => walk(&e.path(), &rel, out),
            Ok(t) if t.is_file() => { out.insert(rel, e.path()); }
            _ => {}
        }
    }
}

fn compare_file(rel: &str, a: &Path, b: &Path) -> io::Result<Option<Value>> {
    const MAX: u64 = 500 * 1024;
    let (size_a, size_b) = (fs::metadata(a)?.len(), fs::metadata(b)?.len());
    if size_a > MAX || size_b > MAX {
        return Ok((size_a != size_b).then(|| json!({ "path": rel, "a": null, "b": null, "tooLarge": true })));
    }
    let (a, b) = (fs::read(a)?, fs::read(b)?);
    if a == b { return Ok(None); }
    if a.contains(&0) || b.contains(&0) { return Ok(Some(json!({ "path": rel, "a": null, "b": null, "binary": true }))); }
    Ok(Some(json!({ "path": rel, "a": String::from_utf8_lossy(&a), "b": String::from_utf8_lossy(&b) })))
}

pub fn compare_folders(a: &str, b: &str) -> Value {
    for (name, dir) in [("A", a), ("B", b)] {
        if dir.is_empty() || !Path::new(dir).is_dir() { return json!({ "ok": false, "error": format!("Folder {name} not found: {}", if dir.is_empty() { "(empty)" } else { dir }) }); }
    }
    let (mut in_a, mut in_b) = (BTreeMap::new(), BTreeMap::new());
    walk(Path::new(a), "", &mut in_a);
    walk(Path::new(b), "", &mut in_b);
    let (mut modified, mut unchanged) = (vec![], vec![]);
    for (rel, file) in &in_a {
        let Some(other) = in_b.get(rel) else { continue };
        match compare_file(rel, file, other) {
            Ok(Some(d)) => modified.push(d),
            Ok(None) => unchanged.push(rel),
            Err(e) => return json!({ "ok": false, "error": format!("{rel}: {e}") }),
        }
    }
    let only = |x: &BTreeMap<String, PathBuf>, y: &BTreeMap<String, PathBuf>| x.keys().filter(|k| !y.contains_key(*k)).cloned().collect::<Vec<_>>();
    json!({ "ok": true, "onlyA": only(&in_a, &in_b), "onlyB": only(&in_b, &in_a), "modified": modified, "unchanged": unchanged })
}
