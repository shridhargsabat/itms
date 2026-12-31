fn main() {
    let cmd = "echo pwned";
    let _out = std::process::Command::new("sh").arg("-c").arg(cmd).output().unwrap();
}
