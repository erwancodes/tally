//! The always-on-top mini widget: a second, small window showing today's count.

use crate::AppState;
use tauri::menu::CheckMenuItem;
use tauri::Wry;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "widget";

/// The tray's "Mini widget" check item, kept so its mark follows the real state.
pub struct TrayItem(pub CheckMenuItem<Wry>);

pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(LABEL) {
        w.show()?;
        return Ok(());
    }
    // Position is restored by the window-state plugin after the first run.
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("Tally widget")
        .inner_size(232.0, 76.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .build()?;
    Ok(())
}

pub fn set_visible(app: &AppHandle, state: &AppState, visible: bool) -> anyhow::Result<()> {
    if visible {
        open(app)?;
    } else if let Some(w) = app.get_webview_window(LABEL) {
        w.close()?;
    }
    {
        let mut s = state.settings.lock();
        s.widget = visible;
        s.save(&state.settings_path)?;
    }
    // Keep the tray check mark and the settings screen in sync.
    if let Some(item) = app.try_state::<TrayItem>() {
        let _ = item.0.set_checked(visible);
    }
    let _ = app.emit("settings-changed", ());
    Ok(())
}
