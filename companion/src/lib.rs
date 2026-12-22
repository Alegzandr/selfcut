//! The SelfCut Companion. `docs/companion-architecture.md` is the contract this
//! crate implements; start there.

pub mod agent;
pub mod app;
pub mod auth;
pub mod client;
pub mod config;
pub mod convert;
pub mod encode;
pub mod engine;
pub mod error;
pub mod ffmpeg;
pub mod files;
pub mod hub;
pub mod install;
pub mod instance;
pub mod log;
pub mod media;
pub mod outputs;
pub mod platform;
pub mod proof;
#[cfg(debug_assertions)]
pub mod rehearsal;
mod run;
mod scratch;
pub mod server;
mod tray;
mod trial;
pub mod update;
pub mod util;
pub mod web;

#[cfg(test)]
pub mod testing;

pub use run::run;
