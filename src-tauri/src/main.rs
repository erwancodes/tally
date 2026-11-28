// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `tally today`, `tally --json`…: print and exit without starting the app.
    if let Some(code) = tally_lib::cli::run() {
        std::process::exit(code);
    }
    tally_lib::run()
}
