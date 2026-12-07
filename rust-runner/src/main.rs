mod contract;
mod redactor;
mod sandbox;

use clap::Parser;
use contract::{JobSpec, RunStatus};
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

fn read_job_input(cli: &Cli) -> Result<String, String> {
    if let Some(path) = &cli.job_file {
        fs::read_to_string(path).map_err(|e| format!("Failed to read job file '{}': {}", path, e))
    } else {
        let mut buf = String::new();
        io::stdin()
            .read_to_string(&mut buf)
            .map_err(|e| format!("Failed to read job JSON from stdin: {}", e))?;
        Ok(buf)
    }
}

fn main() {
    let cli = Cli::parse();
    let raw = match read_job_input(&cli) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{{\"stream\":\"system\",\"line\":\"{}\"}}", e.replace('"', "\\\""));
            std::process::exit(1);
        }
    };

    let spec: JobSpec = match serde_json::from_str(&raw) {
        Ok(s) => s,
        Err(e) => {
            eprintln!(
                "{{\"stream\":\"system\",\"line\":\"Invalid JobSpec JSON: {}\"}}",
                e.to_string().replace('"', "\\\"")
            );
            std::process::exit(1);
        }
    };

    let stderr_sink = Arc::new(Mutex::new(io::stderr()));
    let report = sandbox::execute_job(&spec, stderr_sink);
    let json = serde_json::to_string(&report).expect("ExecutionReport serialization must succeed");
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

    fn base_spec(script: &str) -> JobSpec {
        JobSpec {
            contract_version: CONTRACT_VERSION.to_string(),
            run_id: "test-run-01".to_string(),
            job_id: "test-job-01".to_string(),
            runtime: Runtime::Bash,
            script_body: script.to_string(),
            args: vec![],
            env: HashMap::new(),
            redact_values: vec![],
            working_dir: None,
            timeout_ms: 5_000,
            max_output_bytes: 65_536,
            dry_run: false,
        }
    }

    #[test]
    fn executes_bash_success_and_streams_jsonl() {
        let mut spec = base_spec("#!/usr/bin/env bash\nset -euo pipefail\necho \"hello $TARGET_ENV\"");
        spec.env.insert("TARGET_ENV".to_string(), "staging".to_string());
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success);
        assert_eq!(report.exit_code, Some(0));
        assert!(!report.timed_out);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("hello staging"));
    }

    #[test]
    fn captures_nonzero_exit_code() {
        let spec = base_spec("#!/usr/bin/env bash\necho 'failing' >&2\nexit 42");
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Failed);
        assert_eq!(report.exit_code, Some(42));
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("\"stream\":\"stderr\""));
    }

    #[test]
    fn enforces_hard_timeout_and_kills_process_group() {
        let mut spec = base_spec("#!/usr/bin/env bash\nsleep 15");
        spec.timeout_ms = 250;
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Timeout);
        assert!(report.timed_out);
        assert!(report.duration_ms < 5_000);
    }

    #[test]
    fn redacts_secrets_in_output_streams() {
        let mut spec = base_spec("#!/usr/bin/env bash\necho \"token=$SECRET_KEY\"");
        spec.env.insert("SECRET_KEY".to_string(), "ultra_sensitive_999".to_string());
        spec.redact_values = vec!["ultra_sensitive_999".to_string()];
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(logs.contains("***REDACTED***"));
        assert!(!logs.contains("ultra_sensitive_999"));
    }

    #[test]
    fn executes_dry_run_syntax_validation_without_running_body() {
        let mut spec = base_spec("#!/usr/bin/env bash\necho 'SHOULD_NOT_RUN'\nexit 1");
        spec.dry_run = true;
        let sink = Arc::new(Mutex::new(Vec::<u8>::new()));
        let report = sandbox::execute_job(&spec, Arc::clone(&sink));

        assert_eq!(report.status, RunStatus::Success);
        let logs = String::from_utf8(sink.lock().unwrap().clone()).unwrap();
        assert!(!logs.contains("SHOULD_NOT_RUN"));
    }

    #[test]
    fn rejects_invalid_contract_version() {
        let mut spec = base_spec("echo ok");
        spec.contract_version = "2.0".to_string();
        let err = spec.validate().unwrap_err();
        assert!(err.contains("Unsupported contract_version"));
    }
}
