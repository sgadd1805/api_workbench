//! API Workbench's backend, without a window or Tauri, so it can be tested on its own.
//! Each module stands in for one of the Electron app's main/*.js files and answers with the same shapes.
pub mod connect;
pub mod cookies;
pub mod files;
pub mod http;
pub mod records;
pub mod secrets;
pub mod storage;
pub mod wire;
