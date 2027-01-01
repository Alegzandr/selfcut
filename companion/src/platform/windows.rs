use std::ffi::{OsStr, OsString, c_void};
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
    SetHandleInformation,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows_sys::Win32::System::Console::{
    ATTACH_PARENT_PROCESS, AttachConsole, GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
    STD_OUTPUT_HANDLE, SetStdHandle,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::Threading::{
    CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, DETACHED_PROCESS,
    OpenProcess, PROCESS_TERMINATE, TerminateProcess,
};
use windows_sys::Win32::UI::Shell::{FOLDERID_Videos, SHGetKnownFolderPath, ShellExecuteW};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::log;

pub fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

/// Console programs started by an app without a console flash one open.
pub fn no_console(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

/// This is a windowless program, which a terminal neither waits for nor gives
/// its output to. For the support commands, write to that terminal anyway. When
/// the output is a pipe or a file, as for `mcp`, there is nothing to do.
pub fn attach_console() {
    // SAFETY: plain system calls on handles this process owns.
    unsafe {
        let current = GetStdHandle(STD_OUTPUT_HANDLE);
        if !current.is_null() && current != INVALID_HANDLE_VALUE {
            return;
        }
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        let console = CreateFileW(
            wide("CONOUT$").as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            null(),
            OPEN_EXISTING,
            0,
            null_mut(),
        );
        if console != INVALID_HANDLE_VALUE {
            SetStdHandle(STD_OUTPUT_HANDLE, console);
            SetStdHandle(STD_ERROR_HANDLE, console);
        }
    }
}

/// The pipes an agent gave to `mcp` are inheritable. A tray app started from
/// there would hold them open for good, and the agent would never see them end.
pub fn keep_stdio_private() {
    for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: a null or invalid handle makes the call fail, nothing more.
        unsafe { SetHandleInformation(GetStdHandle(which), HANDLE_FLAG_INHERIT, 0) };
    }
}

/// Start something that outlives this process and the job it may be part of.
pub fn spawn_detached(command: &mut Command) -> io::Result<()> {
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    // A job can forbid leaving it. Then being part of it is what there is.
    command
        .creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
        .or_else(|_| command.creation_flags(flags).spawn())
        .map(drop)
}

/// At once, without asking.
pub fn kill(pid: u32) {
    // SAFETY: the handle is checked, and closed after its only use.
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !process.is_null() {
            TerminateProcess(process, 1);
            CloseHandle(process);
        }
    }
}

/// A web address or a folder, in whatever the user opens it with.
pub fn open(target: impl AsRef<OsStr>) {
    let (verb, target) = (wide("open"), wide(target));
    // What handles it may be a shell extension, which wants COM set up in its
    // own way: on a thread of its own, and not on one of the runtime's.
    std::thread::spawn(move || {
        let how = (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32;
        // SAFETY: both strings are null-terminated and live through the call, and
        // COM is given back as often as it was taken.
        let result = unsafe {
            let ready = CoInitializeEx(null(), how) >= 0;
            let (verb, target) = (verb.as_ptr(), target.as_ptr());
            let result =
                ShellExecuteW(null_mut(), verb, target, null(), null(), SW_SHOWNORMAL) as isize;
            if ready {
                CoUninitialize();
            }
            result
        };
        // An error code dressed up as a handle.
        if result <= 32 {
            log!("cannot open: error {result}");
        }
    });
}

/// Show a file in its folder, selected.
pub fn reveal(path: &Path) {
    // Explorer parses its command line in its own way: the quotes go around the
    // path only. No Windows path contains one.
    let mut argument = OsString::from("/select,\"");
    argument.push(path);
    argument.push("\"");
    let _ = Command::new("explorer.exe").raw_arg(argument).spawn();
}

/// `None` when the profile has no such folder.
pub fn videos_folder() -> Option<PathBuf> {
    let mut text = null_mut();
    // SAFETY: on success `text` is a null-terminated string this must free, and
    // on failure it is null, which freeing accepts.
    unsafe {
        let found = SHGetKnownFolderPath(&FOLDERID_Videos, 0, null_mut(), &mut text);
        let path = (found == 0 && !text.is_null()).then(|| {
            let length = (0..).take_while(|&at| *text.add(at) != 0).count();
            PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(text, length)))
        });
        CoTaskMemFree(text as *const c_void);
        path
    }
}

/// A browser and everything it started, in a job the system ends together with
/// the last handle to it: ours, closed on drop or by the end of this process.
pub struct Tree(HANDLE);

// SAFETY: a job handle can be used and closed from any thread.
unsafe impl Send for Tree {}
unsafe impl Sync for Tree {}

impl Tree {
    pub fn prepare(command: &mut Command) {
        no_console(command);
    }

    pub fn adopt(child: &tokio::process::Child, _folder: &Path) -> io::Result<Self> {
        let process = child.raw_handle().ok_or(io::ErrorKind::NotFound)?;
        // SAFETY: the structure is plain data for which zero is valid, its size
        // is given, and the process handle is alive as long as `child`.
        unsafe {
            let job = Self(CreateJobObjectW(null(), null()));
            if job.0.is_null() {
                return Err(io::Error::last_os_error());
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let set = SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            );
            if set == 0 || AssignProcessToJobObject(job.0, process.cast()) == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and closed once.
        unsafe { CloseHandle(self.0) };
    }
}

/// Resolves on Ctrl+C, which only a run with a console gets. Heard from the call
/// on, not from the first poll.
pub fn asked_to_stop() -> impl Future<Output = ()> + Send + use<> {
    let asked = tokio::signal::windows::ctrl_c().ok();
    async move {
        match asked {
            Some(mut asked) => drop(asked.recv().await),
            None => std::future::pending().await,
        }
    }
}
