// Without this, Windows opens a console window with the tray app.
#![cfg_attr(windows, windows_subsystem = "windows")]

fn main() -> std::process::ExitCode {
    selfcut_companion::run(std::env::args_os().skip(1))
}
