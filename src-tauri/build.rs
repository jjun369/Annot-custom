fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "native_request",
            "select_directory",
            "export_backup_zip",
            "inspect_backup_zip",
            "restore_legacy_backup",
            "restore_snapshot_backup",
            "open_side_chat",
            "side_chat_source_jump",
            "open_pdf_chat",
            "get_pdf_chat_state",
            "get_pdf_chat_bootstrap",
            "take_pdf_chat_transfer",
            "return_pdf_chat_to_reader",
            "set_display_theme",
            "finish_window_close",
        ]),
    ))
    .expect("could not build PageDock application manifest");
}
