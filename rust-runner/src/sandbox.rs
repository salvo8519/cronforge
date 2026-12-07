use crate::contract::{ExecutionReport, JobSpec, LogLineEvent, RunStatus, CONTRACT_VERSION};
use crate::redactor::{OutputBudget, SecretRedactor};
use chrono::Utc;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

static RUN_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

#[cfg(unix)]
mod platform {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;
    use std::path::Path;
    use std::process::{Child, Command};
    use std::thread;
    use std::time::Duration;

    const KILL_GRACE_MS: u64 = 500;

    pub fn apply_safe_env(cmd: &mut Command, run_dir: &Path) {
        cmd.env("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
            .env("HOME", run_dir)
            .env("TMPDIR", run_dir)
            .env("TEMP", run_dir);
    }

    pub fn set_owner_only_permissions(path: &Path) -> Result<(), String> {
        fs::set_permissions(path, Permissions::from_mode(0o700))
            .map_err(|e| format!("Failed to set 0700 permissions on '{}': {}", path.display(), e))
    }

    pub fn configure_command_isolation(cmd: &mut Command) {
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }

    pub struct ProcessTreeGuard {
        pgid: i32,
    }

    impl ProcessTreeGuard {
        pub fn attach(child: &Child) -> Self {
            Self {
                pgid: child.id() as i32,
            }
        }

        pub fn kill_tree(&self) {
            unsafe {
                libc::kill(-self.pgid, libc::SIGTERM);
            }
            thread::sleep(Duration::from_millis(KILL_GRACE_MS));
            unsafe {
                libc::kill(-self.pgid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
mod platform {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::process::{Child, Command};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub fn apply_safe_env(cmd: &mut Command, run_dir: &Path) {
        let path = std::env::var("PATH").unwrap_or_else(|_| {
            "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0".to_string()
        });
        cmd.env("PATH", path)
            .env("HOME", run_dir)
            .env("USERPROFILE", run_dir)
            .env("APPDATA", run_dir)
            .env("LOCALAPPDATA", run_dir)
            .env("TMPDIR", run_dir)
            .env("TMP", run_dir)
            .env("TEMP", run_dir);

        // Preserve core Windows OS variables required by PowerShell, cmd, and Win32 subsystems
        for key in [
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "SYSTEMDRIVE",
            "PROGRAMFILES",
            "PROGRAMFILES(X86)",
            "COMMONPROGRAMFILES",
            "PROCESSOR_ARCHITECTURE",
            "NUMBER_OF_PROCESSORS",
            "OS",
            "PSMODULEPATH",
        ] {
            if let Ok(val) = std::env::var(key) {
                cmd.env(key, val);
            }
        }
    }

    pub fn set_owner_only_permissions(_path: &Path) -> Result<(), String> {
        Ok(())
    }

    pub fn configure_command_isolation(_cmd: &mut Command) {
        // Isolation is enforced via Windows Job Object immediately after spawn
    }

    pub struct ProcessTreeGuard {
        job_handle: HANDLE,
    }

    impl ProcessTreeGuard {
        pub fn attach(child: &Child) -> Self {
            unsafe {
                let job = CreateJobObjectW(null(), null());
                if !job.is_null() {
                    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                    let _ = SetInformationJobObject(
                        job,
                        JobObjectExtendedLimitInformation,
                        &info as *const _ as *const _,
                        size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                    );
                    let proc_handle = child.as_raw_handle() as HANDLE;
                    let _ = AssignProcessToJobObject(job, proc_handle);
                }
                Self { job_handle: job }
            }
        }

        pub fn kill_tree(&self) {
            unsafe {
                if !self.job_handle.is_null() {
                    let _ = TerminateJobObject(self.job_handle, 124);
                }
            }
        }
    }

    impl Drop for ProcessTreeGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.job_handle.is_null() {
                    let _ = CloseHandle(self.job_handle);
                    self.job_handle = null_mut();
                }
            }
        }
    }
}

pub fn compute_sha256_hex(content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(content.as_bytes());
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn emit_log_event<W: Write>(writer: &Arc<Mutex<W>>, run_id: &str, stream: &str, line: String) {
    let event = LogLineEvent {
        ts: Utc::now().to_rfc3339(),
        run_id: run_id.to_string(),
        stream: stream.to_string(),
        line,
    };
    if let Ok(json) = serde_json::to_string(&event) {
        if let Ok(mut guard) = writer.lock() {
            let _ = writeln!(guard, "{}", json);
            let _ = guard.flush();
        }
    }
}

fn create_isolated_run_dir(spec: &JobSpec) -> Result<(PathBuf, bool), String> {
    let (base, should_cleanup) = match &spec.working_dir {
        Some(dir) if !dir.trim().is_empty() => (PathBuf::from(dir), false),
        _ => {
            let seq = RUN_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
            let nanos = Utc::now().timestamp_nanos_opt().unwrap_or(0);
            let dir = std::env::temp_dir().join(format!(
                "cronforge-rust-{}-{}-{}-{}",
                spec.run_id.replace(|c: char| !c.is_ascii_alphanumeric(), "_"),
                std::process::id(),
                seq,
                nanos
            ));
            (dir, true)
        }
    };
    fs::create_dir_all(&base).map_err(|e| format!("Failed to create run directory: {}", e))?;
    platform::set_owner_only_permissions(&base)?;
    Ok((base, should_cleanup))
}

pub fn execute_job<W: Write + Send + 'static>(
    spec: &JobSpec,
    log_sink: Arc<Mutex<W>>,
) -> ExecutionReport {
    let start = Instant::now();
    let script_sha256 = compute_sha256_hex(&spec.script_body);

    if let Err(validation_err) = spec.validate() {
        return ExecutionReport {
            contract_version: CONTRACT_VERSION.to_string(),
            run_id: spec.run_id.clone(),
            job_id: spec.job_id.clone(),
            status: RunStatus::Failed,
            exit_code: None,
            duration_ms: start.elapsed().as_millis(),
            timed_out: false,
            output_truncated: false,
            stdout_bytes: 0,
            stderr_bytes: 0,
            script_sha256,
            error: Some(validation_err),
        };
    }

    let (run_dir, should_cleanup) = match create_isolated_run_dir(spec) {
        Ok(d) => d,
        Err(err) => {
            return ExecutionReport {
                contract_version: CONTRACT_VERSION.to_string(),
                run_id: spec.run_id.clone(),
                job_id: spec.job_id.clone(),
                status: RunStatus::Failed,
                exit_code: None,
                duration_ms: start.elapsed().as_millis(),
                timed_out: false,
                output_truncated: false,
                stdout_bytes: 0,
                stderr_bytes: 0,
                script_sha256,
                error: Some(err),
            };
        }
    };

    let cleanup_dir = run_dir.clone();
    let report = run_in_sandbox(spec, &run_dir, &script_sha256, start, log_sink);
    if should_cleanup {
        let _ = fs::remove_dir_all(&cleanup_dir);
    }
    report
}

fn run_in_sandbox<W: Write + Send + 'static>(
    spec: &JobSpec,
    run_dir: &Path,
    script_sha256: &str,
    start: Instant,
    log_sink: Arc<Mutex<W>>,
) -> ExecutionReport {
    let script_path = run_dir.join(format!("script.{}", spec.runtime.file_extension()));
    if let Err(e) = fs::write(&script_path, &spec.script_body) {
        return ExecutionReport {
            contract_version: CONTRACT_VERSION.to_string(),
            run_id: spec.run_id.clone(),
            job_id: spec.job_id.clone(),
            status: RunStatus::Failed,
            exit_code: None,
            duration_ms: start.elapsed().as_millis(),
            timed_out: false,
            output_truncated: false,
            stdout_bytes: 0,
            stderr_bytes: 0,
            script_sha256: script_sha256.to_string(),
            error: Some(format!("Failed to write script file: {}", e)),
        };
    }
    if let Err(e) = platform::set_owner_only_permissions(&script_path) {
        return ExecutionReport {
            contract_version: CONTRACT_VERSION.to_string(),
            run_id: spec.run_id.clone(),
            job_id: spec.job_id.clone(),
            status: RunStatus::Failed,
            exit_code: None,
            duration_ms: start.elapsed().as_millis(),
            timed_out: false,
            output_truncated: false,
            stdout_bytes: 0,
            stderr_bytes: 0,
            script_sha256: script_sha256.to_string(),
            error: Some(e),
        };
    }

    let script_path_str = script_path.to_string_lossy().to_string();
    let mut cmd = Command::new(spec.runtime.binary_name());

    if spec.dry_run {
        cmd.args(spec.runtime.dry_run_args(&script_path_str));
        emit_log_event(
            &log_sink,
            &spec.run_id,
            "system",
            format!("Dry-run syntax check via {}", spec.runtime.binary_name()),
        );
    } else {
        cmd.args(spec.runtime.run_args(&script_path_str));
        cmd.args(&spec.args);
    }

    cmd.current_dir(run_dir)
        .env_clear();
    platform::apply_safe_env(&mut cmd, run_dir);
    cmd.env("CRONFORGE_RUN_ID", &spec.run_id)
        .env("CRONFORGE_JOB_ID", &spec.job_id)
        .env("CRONFORGE_DRY_RUN", if spec.dry_run { "1" } else { "0" })
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    for (k, v) in &spec.env {
        cmd.env(k, v);
    }

    platform::configure_command_isolation(&mut cmd);

    let mut child: Child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return ExecutionReport {
                contract_version: CONTRACT_VERSION.to_string(),
                run_id: spec.run_id.clone(),
                job_id: spec.job_id.clone(),
                status: RunStatus::Failed,
                exit_code: None,
                duration_ms: start.elapsed().as_millis(),
                timed_out: false,
                output_truncated: false,
                stdout_bytes: 0,
                stderr_bytes: 0,
                script_sha256: script_sha256.to_string(),
                error: Some(format!("Failed to spawn runtime: {}", e)),
            };
        }
    };

    let guard = platform::ProcessTreeGuard::attach(&child);
    let child_pid = child.id();
    let redactor = Arc::new(SecretRedactor::new(&spec.redact_values));
    let budget = Arc::new(Mutex::new(OutputBudget::new(spec.max_output_bytes)));

    let stdout_handle = child.stdout.take().map(|stdout| {
        let sink = Arc::clone(&log_sink);
        let redactor = Arc::clone(&redactor);
        let budget = Arc::clone(&budget);
        let run_id = spec.run_id.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let allowed = budget
                    .lock()
                    .map(|mut b| b.record(true, line.len() + 1))
                    .unwrap_or(false);
                if allowed {
                    emit_log_event(&sink, &run_id, "stdout", redactor.redact(&line));
                }
            }
        })
    });

    let stderr_handle = child.stderr.take().map(|stderr| {
        let sink = Arc::clone(&log_sink);
        let redactor = Arc::clone(&redactor);
        let budget = Arc::clone(&budget);
        let run_id = spec.run_id.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let allowed = budget
                    .lock()
                    .map(|mut b| b.record(false, line.len() + 1))
                    .unwrap_or(false);
                if allowed {
                    emit_log_event(&sink, &run_id, "stderr", redactor.redact(&line));
                }
            }
        })
    });

    let timeout = Duration::from_millis(spec.timeout_ms);
    let mut timed_out = false;
    let mut exit_code: Option<i32> = None;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    timed_out = true;
                    emit_log_event(
                        &log_sink,
                        &spec.run_id,
                        "system",
                        format!(
                            "Timeout of {}ms exceeded; terminating isolated process tree (pid={})",
                            spec.timeout_ms, child_pid
                        ),
                    );
                    guard.kill_tree();
                    let _ = child.kill();
                    if let Ok(status) = child.wait() {
                        exit_code = status.code();
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(_) => {
                break;
            }
        }
    }

    if let Some(h) = stdout_handle {
        let _ = h.join();
    }
    if let Some(h) = stderr_handle {
        let _ = h.join();
    }

    let (stdout_bytes, stderr_bytes, output_truncated) = budget
        .lock()
        .map(|b| (b.stdout_bytes, b.stderr_bytes, b.truncated))
        .unwrap_or((0, 0, false));

    let (status, error) = if timed_out {
        (
            RunStatus::Timeout,
            Some(format!("Process exceeded timeout of {}ms", spec.timeout_ms)),
        )
    } else if exit_code == Some(0) {
        (RunStatus::Success, None)
    } else {
        (
            RunStatus::Failed,
            Some(format!(
                "Process exited with non-zero code {:?}",
                exit_code
            )),
        )
    };

    ExecutionReport {
        contract_version: CONTRACT_VERSION.to_string(),
        run_id: spec.run_id.clone(),
        job_id: spec.job_id.clone(),
        status,
        exit_code,
        duration_ms: start.elapsed().as_millis(),
        timed_out,
        output_truncated,
        stdout_bytes,
        stderr_bytes,
        script_sha256: script_sha256.to_string(),
        error,
    }
}
