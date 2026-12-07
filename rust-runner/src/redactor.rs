pub const REDACTED_MARKER: &str = "***REDACTED***";

#[derive(Debug, Clone)]
pub struct SecretRedactor {
    secrets: Vec<String>,
}

impl SecretRedactor {
    pub fn new(raw_values: &[String]) -> Self {
        let mut secrets: Vec<String> = raw_values
            .iter()
            .filter(|s| s.len() >= 4)
            .cloned()
            .collect();
        // Sort longest-first to avoid partial masking of overlapping secrets
        secrets.sort_by(|a, b| b.len().cmp(&a.len()));
        secrets.dedup();
        Self { secrets }
    }

    /// Zero-panic deterministic redaction of all registered secret strings.
    pub fn redact(&self, input: &str) -> String {
        if input.is_empty() || self.secrets.is_empty() {
            return input.to_string();
        }
        let mut output = input.to_string();
        for secret in &self.secrets {
            if output.contains(secret.as_str()) {
                output = output.replace(secret.as_str(), REDACTED_MARKER);
            }
        }
        output
    }
}

#[derive(Debug)]
pub struct OutputBudget {
    max_bytes: usize,
    used_bytes: usize,
    pub stdout_bytes: usize,
    pub stderr_bytes: usize,
    pub truncated: bool,
}

impl OutputBudget {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            used_bytes: 0,
            stdout_bytes: 0,
            stderr_bytes: 0,
            truncated: false,
        }
    }

    /// Accounts bytes in constant memory and returns whether the line should be emitted.
    pub fn record(&mut self, is_stdout: bool, byte_len: usize) -> bool {
        if is_stdout {
            self.stdout_bytes = self.stdout_bytes.saturating_add(byte_len);
        } else {
            self.stderr_bytes = self.stderr_bytes.saturating_add(byte_len);
        }

        if self.used_bytes.saturating_add(byte_len) > self.max_bytes {
            self.truncated = true;
            return false;
        }
        self.used_bytes = self.used_bytes.saturating_add(byte_len);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_overlapping_secrets_longest_first() {
        let redactor = SecretRedactor::new(&[
            "secret".to_string(),
            "super_secret_token".to_string(),
        ]);
        let line = "Using super_secret_token and secret in request";
        assert_eq!(
            redactor.redact(line),
            "Using ***REDACTED*** and ***REDACTED*** in request"
        );
    }

    #[test]
    fn enforces_output_byte_budget() {
        let mut budget = OutputBudget::new(10);
        assert!(budget.record(true, 6));
        assert!(!budget.record(true, 5));
        assert!(budget.truncated);
        assert_eq!(budget.stdout_bytes, 11);
    }
}
