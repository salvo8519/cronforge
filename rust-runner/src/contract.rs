use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const CONTRACT_VERSION: &str = "1.0";
pub const MAX_ALLOWED_TIMEOUT_MS: u64 = 3_600_000;
pub const MAX_ALLOWED_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Runtime {
    Bash,
    Sh,
    Python3,
    Node,
    Powershell,
}

impl Runtime {
    pub fn binary_name(self) -> &'static str {
        match self {
            Runtime::Bash => "bash",
            Runtime::Sh => "sh",
            Runtime::Python3 => {
                #[cfg(windows)]
                {
                    "python"
                }
                #[cfg(not(windows))]
                {
                    "python3"
                }
            }
            Runtime::Node => "node",
            Runtime::Powershell => {
                #[cfg(windows)]
                {
                    "powershell.exe"
                }
                #[cfg(not(windows))]
                {
                    "pwsh"
                }
            }
        }
    }

    pub fn file_extension(self) -> &'static str {
        match self {
            Runtime::Bash | Runtime::Sh => "sh",
            Runtime::Python3 => "py",
            Runtime::Node => "mjs",
            Runtime::Powershell => "ps1",
        }
    }

    pub fn run_args(self, script_path: &str) -> Vec<String> {
        match self {
            Runtime::Powershell => vec![
                "-NoProfile".to_string(),
                "-NonInteractive".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-File".to_string(),
                script_path.to_string(),
            ],
            _ => vec![script_path.to_string()],
        }
    }

    pub fn dry_run_args(self, script_path: &str) -> Vec<String> {
        match self {
            Runtime::Bash | Runtime::Sh => vec!["-n".to_string(), script_path.to_string()],
            Runtime::Python3 => vec!["-m".to_string(), "py_compile".to_string(), script_path.to_string()],
            Runtime::Node => vec!["--check".to_string(), script_path.to_string()],
            Runtime::Powershell => {
                let escaped = script_path.replace('\'', "''");
                vec![
                    "-NoProfile".to_string(),
                    "-NonInteractive".to_string(),
                    "-Command".to_string(),
                    format!(
                        "$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('{}',[ref]$t,[ref]$e);if($e -and $e.Count -gt 0){{$e|ForEach-Object{{[Console]::Error.WriteLine($_.Message)}};exit 1}}",
                        escaped
                    ),
                ]
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RunStatus {
    Success,
    Failed,
    Timeout,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobSpec {
    pub contract_version: String,
    pub run_id: String,
    pub job_id: String,
    pub runtime: Runtime,
    pub script_body: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub redact_values: Vec<String>,
    pub working_dir: Option<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_max_output_bytes")]
    pub max_output_bytes: usize,
    #[serde(default)]
    pub dry_run: bool,
}

fn default_timeout_ms() -> u64 {
    30_000
}

fn default_max_output_bytes() -> usize {
    1_048_576
}

impl JobSpec {
    pub fn validate(&self) -> Result<(), String> {
        if self.contract_version != CONTRACT_VERSION {
            return Err(format!(
                "Unsupported contract_version '{}'; expected '{}'",
                self.contract_version, CONTRACT_VERSION
            ));
        }
        if self.run_id.trim().is_empty() {
            return Err("run_id must not be empty".to_string());
        }
        if self.job_id.trim().is_empty() {
            return Err("job_id must not be empty".to_string());
        }
        if self.script_body.trim().is_empty() {
            return Err("script_body must not be empty".to_string());
        }
        if self.timeout_ms == 0 || self.timeout_ms > MAX_ALLOWED_TIMEOUT_MS {
            return Err(format!(
                "timeout_ms must be between 1 and {}",
                MAX_ALLOWED_TIMEOUT_MS
            ));
        }
        if self.max_output_bytes == 0 || self.max_output_bytes > MAX_ALLOWED_OUTPUT_BYTES {
            return Err(format!(
                "max_output_bytes must be between 1 and {}",
                MAX_ALLOWED_OUTPUT_BYTES
            ));
        }
        for key in self.env.keys() {
            if key.is_empty() || key.contains('=') || key.contains('\0') {
                return Err(format!("Invalid environment variable key '{}'", key));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogLineEvent {
    pub ts: String,
    pub run_id: String,
    pub stream: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionReport {
    pub contract_version: String,
    pub run_id: String,
    pub job_id: String,
    pub status: RunStatus,
    pub exit_code: Option<i32>,
    pub duration_ms: u128,
    pub timed_out: bool,
    pub output_truncated: bool,
    pub stdout_bytes: usize,
    pub stderr_bytes: usize,
    pub script_sha256: String,
    pub error: Option<String>,
}
