use std::ffi::OsStr;
use std::io;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};

use crate::log;

/// Console windows are a Windows problem.
pub fn no_console(_command: &mut Command) {}
pub fn attach_console() {}
pub fn keep_stdio_private() {}

/// Start something that outlives this process and the terminal it came from.
pub fn spawn_detached(command: &mut Command) -> io::Result<()> {
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe and touches no memory.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    reap(command.spawn()?);
    Ok(())
}

/// Wait for a child nobody else will, so that it does not stay a zombie.
fn reap(mut child: Child) {
    std::thread::spawn(move || child.wait());
}

/// At once, without asking.
pub fn kill(pid: u32) {
    if let Ok(pid @ 2..) = i32::try_from(pid) {
        // SAFETY: a plain system call.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
}

/// A web address or a folder, in whatever the user opens it with.
pub fn open(target: impl AsRef<OsStr>) {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    run_quietly(Command::new(opener).arg(target));
}

/// Show a file in its folder. Linux has no common way to also select it.
pub fn reveal(path: &Path) {
    if cfg!(target_os = "macos") {
        run_quietly(Command::new("open").arg("-R").arg(path));
    } else if let Some(folder) = path.parent() {
        open(folder);
    }
}

fn run_quietly(command: &mut Command) {
    if let Err(err) = spawn_detached(command) {
        log!("cannot open: {err}");
    }
}

/// A browser and everything it started, taken down together, whatever happens
/// to this process.
pub struct Tree {
    group: libc::pid_t,
    watcher: Option<Child>,
}

impl Tree {
    /// Before spawning: its processes will form a group of their own.
    pub fn prepare(command: &mut Command) {
        command.process_group(0);
    }

    /// Nothing tells a process group that its creator was killed, so a shell
    /// waits for it: the pipe it reads from closes when this process ends, even
    /// by a crash. It also removes the folder the browser was using.
    pub fn adopt(child: &tokio::process::Child, folder: &Path) -> io::Result<Self> {
        let group = child.id().ok_or(io::ErrorKind::NotFound)? as libc::pid_t;
        let watcher = Command::new("/bin/sh")
            .args(["-c", r#"read _; kill -9 "-$1"; sleep 1; rm -rf -- "$2""#, "sh"])
            .arg(group.to_string())
            .arg(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn();
        if let Err(err) = &watcher {
            log!("browser not watched: {err}");
        }
        Ok(Self { group, watcher: watcher.ok() })
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        // SAFETY: plain system call. The group is ours: it was created for the
        // browser, and its number is not reused while any member is left.
        unsafe { libc::kill(-self.group, libc::SIGKILL) };
        if let Some(mut watcher) = self.watcher.take() {
            let _ = watcher.kill();
            let _ = watcher.wait();
        }
    }
}

/// Resolves when the system or a terminal asks this process to end. Heard from
/// the call on, not from the first poll: until then, being asked is being killed.
pub fn asked_to_stop() -> impl Future<Output = ()> + Send + use<> {
    use tokio::signal::unix::{Signal, SignalKind, signal};
    async fn heard(signal: Option<Signal>) {
        match signal {
            Some(mut signal) => drop(signal.recv().await),
            None => std::future::pending().await,
        }
    }
    let [terminate, interrupt, hangup] =
        [SignalKind::terminate(), SignalKind::interrupt(), SignalKind::hangup()]
            .map(|kind| signal(kind).ok());
    async move {
        tokio::select! {
            () = heard(terminate) => {}
            () = heard(interrupt) => {}
            () = heard(hangup) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[tokio::test]
    async fn a_tree_goes_down_with_its_children() {
        let dir = tempfile::tempdir().unwrap();
        let mut command = tokio::process::Command::new("/bin/sh");
        let file = dir.path().join("pid");
        command.args(["-c", "sleep 60 & echo $! > \"$1\"; wait", "sh"]).arg(&file);
        Tree::prepare(command.as_std_mut());
        let mut child = command.spawn().unwrap();
        let tree = Tree::adopt(&child, &dir.path().join("none")).unwrap();
        let grandchild: i32 = loop {
            tokio::time::sleep(Duration::from_millis(20)).await;
            if let Some(pid) =
                std::fs::read_to_string(&file).ok().and_then(|pid| pid.trim().parse().ok())
            {
                break pid;
            }
        };
        assert!(alive(grandchild));
        drop(tree);
        child.wait().await.unwrap();
        for _ in 0..100 {
            // Reparented, it is gone or a zombie someone else has to reap.
            let state = std::fs::read_to_string(format!("/proc/{grandchild}/stat"));
            if !alive(grandchild) || state.is_ok_and(|stat| stat.contains(") Z ")) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the grandchild survived");
    }

    #[test]
    fn the_watcher_cleans_up_after_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("profile");
        std::fs::create_dir(&profile).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let (tree, mut child) = runtime.block_on(async {
            let mut command = tokio::process::Command::new("/bin/sleep");
            command.arg("60");
            Tree::prepare(command.as_std_mut());
            let child = command.spawn().unwrap();
            (Tree::adopt(&child, &profile).unwrap(), child)
        });
        // What the end of this process would do: close the pipe, and nothing else.
        let mut tree = std::mem::ManuallyDrop::new(tree);
        drop(tree.watcher.as_mut().unwrap().stdin.take());
        let status = runtime.block_on(child.wait()).unwrap();
        assert!(!status.success());
        tree.watcher.as_mut().unwrap().wait().unwrap();
        assert!(!profile.exists());
    }
}
