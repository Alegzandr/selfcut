//! `public/install.sh` and `public/install.ps1`, with a GitHub of our own in
//! place of the real one: which release they take, and what they refuse.

use std::path::Path;
use std::process::{Command, Output};

use selfcut_companion::update::asset_name;
use selfcut_companion::util::{hex, sha256};

/// As GitHub answers: by date, everything mixed up, texts included, and the
/// fields in its order, which `install.sh` goes by.
fn releases() -> String {
    let release = |tag: &str, draft: bool, prerelease: bool| {
        format!(
            r#"{{
    "url": "https://api.github.com/repos/x/y/releases/1",
    "author": {{ "login": "someone", "site_admin": false }},
    "tag_name": "{tag}",
    "name": "SelfCut, {tag}",
    "draft": {draft},
    "immutable": false,
    "prerelease": {prerelease},
    "assets": [{{ "name": "{}", "uploader": {{ "login": "someone" }} }}],
    "body": "\"tag_name\": \"companion-v98.0.0\", \"draft\": true, {{see}},\n\"tag_name\":"
  }}"#,
            asset_name()
        )
    };
    let list = [
        release("companion-v0.9.12", false, false),
        release("companion-v3.0.0", true, false),
        release("v7.0.0", false, false),
        release("companion-v0.10.2", false, false),
        release("companion-v2.0.0", false, true),
        release("companion-v2.0.0-rc.1", false, false),
        release("companion-v0.10.1", false, false),
        release("companion-v01.0.0", false, false),
    ];
    format!("[\n  {}\n]\n", list.join(",\n  "))
}

/// `right`: whether the checksum is that of the file.
fn publish(folder: &Path, binary: &[u8], right: bool) {
    let digest = hex(&sha256(if right { binary } else { b"another" }));
    std::fs::write(folder.join("releases"), releases()).unwrap();
    std::fs::write(folder.join("binary"), binary).unwrap();
    std::fs::write(folder.join("SHA256SUMS"), format!("{digest}  {}\n", asset_name())).unwrap();
}

fn said(output: &Output) -> String {
    String::from_utf8_lossy(&[&*output.stdout, &output.stderr].concat()).into_owned()
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// Runs the script with a `curl` that serves `folder` and notes what is
    /// asked. The binary it installs notes that it was run.
    fn install(folder: &Path) -> Output {
        let bin = folder.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let curl = "#!/bin/sh\n\
            while [ $# -gt 1 ]; do [ \"$1\" = -o ] && out=$2; shift; done\n\
            echo \"$1\" >>\"$SERVED/asked\"\n\
            case \"$1\" in\n\
              https://api.github.com/*) cp \"$SERVED/releases\" \"$out\" ;;\n\
              */SHA256SUMS) cp \"$SERVED/SHA256SUMS\" \"$out\" ;;\n\
              https://github.com/*) cp \"$SERVED/binary\" \"$out\" ;;\n\
              *) exit 22 ;;\n\
            esac\n";
        std::fs::write(bin.join("curl"), curl).unwrap();
        std::fs::set_permissions(bin.join("curl"), PermissionsExt::from_mode(0o755)).unwrap();
        let path = std::env::var("PATH").unwrap();
        Command::new("/bin/sh")
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/../public/install.sh"))
            .env("PATH", format!("{}:{path}", bin.display()))
            .env("SERVED", folder)
            .output()
            .unwrap()
    }

    const BINARY: &[u8] = b"#!/bin/sh\necho \"$@\" >\"$SERVED/ran\"\n";

    #[test]
    fn install_sh_takes_the_highest_release_for_everyone() {
        let folder = tempfile::tempdir().unwrap();
        publish(folder.path(), BINARY, true);
        // Spread out or on one line: GitHub does either.
        for compact in [false, true] {
            if compact {
                let text = releases().replace("\n", "").replace("\": ", "\":").replace("  ", "");
                std::fs::write(folder.path().join("releases"), text).unwrap();
            }
            let output = install(folder.path());
            assert!(output.status.success(), "{}", said(&output));
            assert!(said(&output).contains("Companion 0.10.2..."), "{}", said(&output));
            let asked = std::fs::read_to_string(folder.path().join("asked")).unwrap();
            assert!(asked.contains(&format!("/companion-v0.10.2/{}\n", asset_name())), "{asked}");
            let ran = folder.path().join("ran");
            assert_eq!(std::fs::read_to_string(&ran).unwrap(), "install\n");
            std::fs::remove_file(ran).unwrap();
        }
        std::fs::write(folder.path().join("releases"), "[]").unwrap();
        let output = install(folder.path());
        assert!(!output.status.success() && said(&output).contains("no release yet"));
    }

    #[test]
    fn install_sh_runs_nothing_that_does_not_match_its_checksum() {
        let folder = tempfile::tempdir().unwrap();
        publish(folder.path(), BINARY, false);
        let output = install(folder.path());
        assert!(!output.status.success());
        assert!(said(&output).contains("does not match its checksum"), "{}", said(&output));
        assert!(!folder.path().join("ran").exists());
        std::fs::write(folder.path().join("SHA256SUMS"), "00  something-else\n").unwrap();
        let output = install(folder.path());
        assert!(said(&output).contains("has no checksum"), "{}", said(&output));
        assert!(!folder.path().join("ran").exists());
    }
}

/// Also anywhere else, for whoever has a PowerShell: `SELFCUT_TEST_PWSH`.
fn powershell() -> Option<std::ffi::OsString> {
    std::env::var_os("SELFCUT_TEST_PWSH").or(cfg!(windows).then(|| "powershell".into()))
}

/// Functions come before cmdlets of the same name, which is how this serves.
fn install_ps1(folder: &Path) -> Output {
    let script = r#"
        function Invoke-RestMethod { param($Uri, [switch]$UseBasicParsing)
            $list = Get-Content -Raw "$env:SERVED/releases" | ConvertFrom-Json
            Write-Output -NoEnumerate $list
        }
        function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing)
            Add-Content "$env:SERVED/asked" $Uri
            if ($Uri -like '*/SHA256SUMS') { Copy-Item "$env:SERVED/SHA256SUMS" $OutFile }
            else { Copy-Item "$env:SERVED/binary" $OutFile }
        }
        function Start-Process { param($FilePath, $ArgumentList, [switch]$PassThru)
            Set-Content "$env:SERVED/ran" $ArgumentList
            $done = [pscustomobject]@{ Handle = 1; ExitCode = 0 }
            $done | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value {} -PassThru
        }
        Get-Content -Raw $env:SCRIPT | Invoke-Expression
    "#;
    Command::new(powershell().unwrap())
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("SERVED", folder)
        .env("SCRIPT", concat!(env!("CARGO_MANIFEST_DIR"), "/../public/install.ps1"))
        .output()
        .unwrap()
}

#[test]
fn install_ps1_takes_the_highest_release_and_checks_it() {
    if powershell().is_none() {
        return;
    }
    let folder = tempfile::tempdir().unwrap();
    // The script installs the one Windows build there is, wherever this runs.
    let publish = |right| {
        publish(folder.path(), b"binary", right);
        let sums = folder.path().join("SHA256SUMS");
        let text = std::fs::read_to_string(&sums).unwrap();
        let windows = "selfcut-companion-windows-x64.exe";
        std::fs::write(sums, text.replace(&asset_name(), windows)).unwrap();
    };
    publish(false);
    let output = install_ps1(folder.path());
    assert!(!output.status.success());
    assert!(said(&output).contains("does not match its checksum"), "{}", said(&output));
    assert!(!folder.path().join("ran").exists());

    publish(true);
    let output = install_ps1(folder.path());
    assert!(output.status.success(), "{}", said(&output));
    assert!(said(&output).contains("Companion 0.10.2..."), "{}", said(&output));
    assert!(folder.path().join("ran").exists());
}
