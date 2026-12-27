use std::fmt;
use std::io;

/// Typed error domain for the CronForge isolated native runner.
#[derive(Debug)]
pub enum RunnerError {
    ReadInput { source: io::Error, path: Option<String> },
    InvalidJobSpec(serde_json::Error),
    Serialization(serde_json::Error),
}

impl fmt::Display for RunnerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RunnerError::ReadInput { source, path: Some(p) } => {
                write!(f, "Failed to read job file '{}': {}", p, source)
            }
            RunnerError::ReadInput { source, path: None } => {
                write!(f, "Failed to read job JSON from stdin: {}", source)
            }
            RunnerError::InvalidJobSpec(err) => {
                write!(f, "Invalid JobSpec JSON: {}", err)
            }
            RunnerError::Serialization(err) => {
                write!(f, "Failed to serialize ExecutionReport: {}", err)
            }
        }
    }
}

impl std::error::Error for RunnerError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            RunnerError::ReadInput { source, .. } => Some(source),
            RunnerError::InvalidJobSpec(err) | RunnerError::Serialization(err) => Some(err),
        }
    }
}
