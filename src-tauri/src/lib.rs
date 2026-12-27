mod alerts;
pub mod cli;
mod commands;
mod format;
mod limits;
mod pricing;
mod providers;
mod remote;
mod settings;
mod store;
mod tray;
mod updater;
mod watcher;
mod widget;

use parking_lot::Mutex;
use providers::Provider;
use settings::Settings;
use std::path::PathBuf;
use std::sync::Arc;
use store::Store;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_window_state::StateFlags;

pub struct AppState {
    pub store: Mutex<Store>,
    pub settings: Mutex<Settings>,
    pub settings_path: PathBuf,
    pub providers: Vec<Box<dyn Provider>>,
    pub scanning: Mutex<bool>,
    /// Bumped when watched folders change; the watcher thread rebuilds itself.
    pub watch_generation: Mutex<u64>,
    pub alerts: Mutex<alerts::Fired>,
    pub alerts_path: PathBuf,
    pub prices_path: PathBuf,
    /// Last limits saved by each agent.
    pub limits: Mutex<Vec<limits::Snapshot>>,
    pub remote_status: Mutex<remote::Statuses>,
    /// Set to sync remote machines now instead of at the next minute.
    pub remote_kick: Mutex<bool>,
}

pub(crate) fn data_dir() -> PathBuf {
    // For tests and scripts: point Tally at another folder.
    if let Some(dir) = std::env::var_os("TALLY_DATA_DIR") {
        return PathBuf::from(dir);
    }
    dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join("Tally")
}

fn enabled_agents(state: &AppState) -> Vec<String> {
    let s = state.settings.lock();
    state.providers.iter().filter(|p| !s.provider(p.id()).disabled).map(|p| p.id().to_string()).collect()
}

/// Today's tokens, and the agents' limits when they are known.
pub fn refresh_tooltip(app: &AppHandle, state: &AppState) {
    let agents = enabled_agents(state);
    let include_cache = state.settings.lock().include_cache;
    let Ok(total) = state.store.lock().today_total(&agents, include_cache) else { return };
    let mut text = format!("Today: {} tokens", format::compact(total));
    for line in limits::current(state).iter().map(limits::short).filter(|s| !s.is_empty()) {
        text.push_str(&format!("\n{line}"));
    }
    if let Some(tray) = app.tray_by_id(tray::TRAY_ID) {
        let _ = tray.set_tooltip(Some(text));
    }
}

/// Refreshes the tray tooltip, checks alerts and tells the front to reload.
pub fn notify_updated(app: &AppHandle, state: &AppState) {
    refresh_tooltip(app, state);
    let agents = enabled_agents(state);
    let summary = state.store.lock().summary(&agents);
    if let Ok(summary) = summary {
        alerts::check(app, state, &summary);
    }
    let _ = app.emit("usage-updated", ());
}

/// Re-sends totals when the local date changes, so "today" resets at midnight
/// even if no agent writes. Polling (not one long sleep) also survives standby.
fn spawn_day_ticker(app: AppHandle, state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut day = chrono::Local::now().date_naive();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(20));
            let now = chrono::Local::now().date_naive();
            if now != day {
                day = now;
                notify_updated(&app, &state);
            }
        }
    });
}

pub fn full_rescan(app: AppHandle, state: Arc<AppState>) {
    std::thread::spawn(move || {
        if let Err(e) = state.store.lock().reset() {
            eprintln!("tally: reset failed: {e}");
        }
        watcher::scan_all(&app, &state);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let dir = data_dir();
    let store = Store::open(&dir.join("tally.db")).expect("open database");
    let settings_path = dir.join("settings.json");
    let alerts_path = dir.join("alerts.json");
    let prices_path = dir.join("prices.json");
    pricing::load(&prices_path);
    let state = Arc::new(AppState {
        store: Mutex::new(store),
        settings: Mutex::new(Settings::load(&settings_path)),
        settings_path,
        providers: providers::registry(),
        scanning: Mutex::new(false),
        watch_generation: Mutex::new(0),
        alerts: Mutex::new(alerts::Fired::load(&alerts_path)),
        alerts_path,
        prices_path,
        limits: Mutex::new(Vec::new()),
        remote_status: Mutex::new(Default::default()),
        remote_kick: Mutex::new(false),
    });
    let started_hidden = std::env::args().any(|a| a == "--autostart");

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(
            // Size and position only: visibility is decided by `--autostart`.
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Pending::default())
        .manage(state.clone())
        .invoke_handler(tauri::generate_handler![
            commands::get_summary,
            commands::get_daily,
            commands::get_overview,
            commands::get_models,
            commands::get_sessions,
            commands::get_projects,
            commands::get_agents,
            commands::get_limits,
            commands::refresh,
            commands::get_settings,
            commands::set_settings,
            commands::get_prices_updated,
            commands::update_prices,
            commands::get_wrapped,
            commands::get_years,
            commands::set_widget,
            commands::open_main,
            commands::get_remotes,
            commands::sync_remotes,
            updater::get_update,
            updater::install_update,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            tray::build(&handle, state.clone())?;
            if let Some(w) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                let _ = window_vibrancy::apply_mica(&w, Some(true));
                if !started_hidden {
                    let _ = w.show();
                }
            }
            if state.settings.lock().widget {
                let _ = widget::open(&handle);
            }
            spawn_day_ticker(handle.clone(), state.clone());
            limits::spawn(handle.clone(), state.clone());
            updater::spawn(handle.clone());
            watcher::spawn(handle.clone(), state.clone());
            remote::spawn(handle, state.clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing hides to the tray; "Quit" in the menu really exits.
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            // Opening Tally is a good moment to look for a new release.
            WindowEvent::Focused(true) if window.label() == "main" => updater::kick(),
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running tally");
}
