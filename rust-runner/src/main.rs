mod contract;
mod error;
mod redactor;
mod sandbox;

use clap::Parser;
use contract::{JobSpec, RunStatus};
use error::RunnerError;
use std::fs;
use std::io::{self, Read};
use std::sync::{Arc, Mutex};

#[derive(Parser, Debug)]
#[command(name = "rust-runner", version = "1.0.0", about = "CronForge isolated execution engine")]
struct Cli {
    /// Optional path to a JobExecutionContract v1.0 JSON file (defaults to reading stdin)
    #[arg(long)]
    job_file: Option<String>,
}

fn read_job_input(cli: &Cli) -> Result<String, RunnerError> {
    if let Some(path) = &cli.job_file {
        fs::read_to_string(path).map_err(|source| RunnerError::ReadInput {
            source,
            path: Some(path.clone()),
        })
    } else {
        let mut buf = String::new();
        io::stdin()
            .read_to_string(&mut buf)
            .map_err(|source| RunnerError::ReadInput { source, path: None })?;
        Ok(buf)
    }
}

fn parse_job_spec(raw: &str) -> Result<JobSpec, RunnerError> {
    serde_json::from_str(raw).map_err(RunnerError::InvalidJobSpec)
}

fn emit_system_error(err: &RunnerError) {
    let escaped = err.to_string().replace('\\', "\\\\").replace('"', "\\\"");
    eprintln!("{{\"stream\":\"system\",\"line\":\"{}\"}}", escaped);
}

fn main() {
    let cli = Cli::parse();
    let raw = match read_job_input(&cli) {
        Ok(r) => r,
        Err(err) => {
            emit_system_error(&err);
            std::process::exit(1);
        }
    };

    let spec = match parse_job_spec(&raw) {
        Ok(s) => s,
        Err(err) => {
            emit_system_error(&err);
            std::process::exit(1);
        }
    };

    let stderr_sink = Arc::new(Mutex::new(io::stderr()));
    let report = sandbox::execute_job(&spec, stderr_sink);
    let json = match serde_json::to_string(&report).map_err(RunnerError::Serialization) {
        Ok(s) => s,
        Err(err) => {
            emit_system_error(&err);
            std::process::exit(1);
        }
    };
    println!("{}", json);

    if report.status == RunStatus::Success {
        std::process::exit(0);
    } else {
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::{Runtime, CONTRACT_VERSION};
    use std::collections::HashMap;

    fn native_runtime() -> Runtime {
        #[cfg(windows)]
        {
            Runtime::Powershell
        }
        #[cfg(not(windows))]
        {
            Runtime::Bash
        }
    }

    fn base_spec(run_id: &str, script: &str) -> JobSpec {
        JobSpec {
            contract_version: CONTRACT_VERSION.to_string(),
            run_id: run_id.to_string(),
            job_id: "test-job-01".to_string(),
            runtime: native_runtime(),
            script_body: script.to_string(),
            args: vec![],
            env: HashMap::new(),
            redact_values: vec![],
            working_dir: None,
            timeout_ms: 15_000,
            max_output_bytes: 65_536,
            dry_run: false,
        }
    }

    #[test]
    fn executes_bash_success_and_streams_jsonl() {
        #[cfg(windows)]
        let script = "Write-Output \"hello $env:TARGET_ENV\"";
        #[cfg(not(windows))]
        let script = "#!/usr/bin/env bash\nset -euo pipefail\necho \"hello $TARGET_ENV\"";

        let mut spec = base_spec("test-run-success", script);
        spec.env.insert("TARGET_ENV".to_string(), "staging".to_string());
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success, "report={:?}", report);
        assert_eq!(report.exit_code, Some(0));
        assert!(!report.timed_out);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("hello staging"), "logs={}", logs);
    }

    #[test]
    fn captures_nonzero_exit_code() {
        #[cfg(windows)]
        let script = "[Console]::Error.WriteLine('failing')\nexit 42";
        #[cfg(not(windows))]
        let script = "#!/usr/bin/env bash\necho 'failing' >&2\nexit 42";

        let spec = base_spec("test-run-nonzero", script);
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Failed, "report={:?}", report);
        assert_eq!(report.exit_code, Some(42));
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("\"stream\":\"stderr\""), "logs={}", logs);
    }

    #[test]
    fn enforces_hard_timeout_and_kills_process_group() {
        #[cfg(windows)]
        let (script, timeout_ms, max_duration_ms) = ("Start-Sleep -Seconds 15", 500_u64, 10_000_u128);
        #[cfg(not(windows))]
        let (script, timeout_ms, max_duration_ms) = ("#!/usr/bin/env bash\nsleep 15", 250_u64, 5_000_u128);

        let mut spec = base_spec("test-run-timeout", script);
        spec.timeout_ms = timeout_ms;
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Timeout, "report={:?}", report);
        assert!(report.timed_out);
        assert!(report.duration_ms < max_duration_ms, "duration_ms={}", report.duration_ms);
    }

    #[test]
    fn redacts_secrets_in_output_streams() {
        #[cfg(windows)]
        let script = "Write-Output \"token=$env:SECRET_KEY\"";
        #[cfg(not(windows))]
        let script = "#!/usr/bin/env bash\necho \"token=$SECRET_KEY\"";

        let mut spec = base_spec("test-run-redact", script);
        spec.env.insert("SECRET_KEY".to_string(), "ultra_sensitive_999".to_string());
        spec.redact_values = vec!["ultra_sensitive_999".to_string()];
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success, "report={:?}", report);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("***REDACTED***"), "logs={}", logs);
        assert!(!logs.contains("ultra_sensitive_999"), "logs={}", logs);
    }

    #[test]
    fn executes_dry_run_syntax_validation_without_running_body() {
        #[cfg(windows)]
        let script = "Write-Output 'SHOULD_NOT_RUN'\nexit 1";
        #[cfg(not(windows))]
        let script = "#!/usr/bin/env bash\necho 'SHOULD_NOT_RUN'\nexit 1";

        let mut spec = base_spec("test-run-dryrun", script);
        spec.dry_run = true;
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success, "report={:?}", report);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(!logs.contains("SHOULD_NOT_RUN"), "logs={}", logs);
    }

    #[test]
    fn rejects_invalid_contract_version() {
        let mut spec = base_spec("test-run-invalid-contract", "echo ok");
        spec.contract_version = "2.0".to_string();
        let err = spec.validate().unwrap_err();
        assert!(err.contains("Unsupported contract_version"));
    }
}
