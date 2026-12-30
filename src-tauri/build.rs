fn main() {
    // Windows shows the version that is in there.
    println!("cargo:rerun-if-changed=../package.json");
    tauri_build::build()
}
