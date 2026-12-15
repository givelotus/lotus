pub mod keyring_bridge;

use keyring_bridge::{KeyringService, OsKeyringBackend};
use tauri::State;

struct KeyringState {
    service: KeyringService<OsKeyringBackend>,
}

#[tauri::command]
fn keyring_is_available(state: State<'_, KeyringState>) -> bool {
    state.service.is_available()
}

#[tauri::command]
fn keyring_get_or_create_kek(
    slot: String,
    state: State<'_, KeyringState>,
) -> Result<String, String> {
    let kek = state
        .service
        .get_or_create_kek(&slot)
        .map_err(|err| err.to_string())?;
    Ok((*kek).clone())
}

#[tauri::command]
fn keyring_get_kek(
    slot: String,
    state: State<'_, KeyringState>,
) -> Result<Option<String>, String> {
    let kek = state
        .service
        .get_kek(&slot)
        .map_err(|err| err.to_string())?;
    Ok(kek.map(|secret| (*secret).clone()))
}

#[tauri::command]
fn keyring_delete_kek(slot: String, state: State<'_, KeyringState>) -> Result<bool, String> {
    state
        .service
        .delete_kek(&slot)
        .map_err(|err| err.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let keyring_state = KeyringState {
        service: KeyringService::new(OsKeyringBackend),
    };

    tauri::Builder::default()
        .manage(keyring_state)
        .invoke_handler(tauri::generate_handler![
            keyring_is_available,
            keyring_get_or_create_kek,
            keyring_get_kek,
            keyring_delete_kek,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vase desktop application");
}
