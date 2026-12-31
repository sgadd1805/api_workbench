use std::{path::Path, process::Command};

fn main() {
    // The pages are the Electron app's own; prepare.mjs collects them in rust/dist, which goes into the program.
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for part in ["index.html", "tools.html", "notes.html", "preload.js", "renderer", "styles", "assets", "main/secrets.js", "main/history.js", "package-lock.json", "rust/prepare.mjs", "rust/app/webkit.css"] {
        println!("cargo:rerun-if-changed={}", root.join(part).display());
    }
    let done = Command::new("node").arg(root.join("rust/prepare.mjs")).status().expect("Node.js is needed to collect the pages");
    assert!(done.success(), "rust/prepare.mjs failed");
    tauri_build::build()
}
