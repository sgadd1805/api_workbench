//! For tests/parity.mjs: reads one request a line as JSON, sends it, and writes the answer as a line.
use std::io::BufRead;

#[tokio::main]
async fn main() {
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        println!("{}", workbench_core::http::fetch(serde_json::from_str(&line).expect("JSON")).await);
    }
}
