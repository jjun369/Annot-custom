fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["select_directory", "set_display_theme", "finish_window_close"]),
        ),
    )
    .expect("could not build PageDock application manifest");
}
