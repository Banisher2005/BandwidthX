use bandwidthx_common::ipc::{decode_frame, encode_frame};
use bandwidthx_common::wfp::HardenedWfpEngine;
use bandwidthx_common::{
    ExclusiveModeState, IpcRequest, IpcResponse, PidByteCounter, ServiceStatus,
    BANDWIDTHX_IPC_PIPE_NAME, BANDWIDTHX_READONLY_PIPE_NAME,
};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::ClientOptions;

const ERROR_PIPE_BUSY: i32 = 231;
const PIPE_BUSY_MAX_RETRIES: usize = 10;
const PIPE_BUSY_BACKOFF_MS: u64 = 25;
const IPC_IO_TIMEOUT: Duration = Duration::from_secs(5);

/// Authoritative async client bridge communicating with the standalone BandwidthX Privileged Service.
/// Silent local engine fallback is explicitly excluded to maintain a single kernel enforcement authority.
pub struct ServiceClient;

impl Default for ServiceClient {
    fn default() -> Self {
        Self::new()
    }
}

impl ServiceClient {
    pub fn new() -> Self {
        Self
    }

    /// Sends an IPC request to the privileged Windows Service over an explicit Named Pipe.
    /// Retries on `ERROR_PIPE_BUSY` (231) up to 10 times with 25ms backoff, and enforces a 5s I/O timeout.
    async fn send_ipc_on_pipe(
        &self,
        pipe_name: &str,
        request: &IpcRequest,
    ) -> Result<IpcResponse, String> {
        let mut client = None;
        let mut last_err = None;

        for attempt in 0..PIPE_BUSY_MAX_RETRIES {
            match ClientOptions::new().open(pipe_name) {
                Ok(pipe) => {
                    client = Some(pipe);
                    break;
                }
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                    last_err = Some(e);
                    if attempt + 1 < PIPE_BUSY_MAX_RETRIES {
                        tokio::time::sleep(Duration::from_millis(PIPE_BUSY_BACKOFF_MS)).await;
                    }
                }
                Err(e) => {
                    return Err(format!(
                        "BandwidthX Service is offline or unreachable: {}",
                        e
                    ));
                }
            }
        }

        let mut client = match client {
            Some(pipe) => pipe,
            None => {
                let err_detail = last_err
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "pipe busy".to_string());
                return Err(format!(
                    "BandwidthX Service pipe remained busy after {} attempts: {}",
                    PIPE_BUSY_MAX_RETRIES, err_detail
                ));
            }
        };

        let frame = encode_frame(request).map_err(|e| format!("IPC encoding error: {}", e))?;

        let io_future = async {
            client
                .write_all(&frame)
                .await
                .map_err(|e| format!("IPC write error: {}", e))?;

            let mut len_buf = [0u8; 4];
            client
                .read_exact(&mut len_buf)
                .await
                .map_err(|e| format!("IPC read length error: {}", e))?;
            let len = u32::from_be_bytes(len_buf) as usize;

            if len == 0 || len > 1024 * 1024 {
                return Err(format!(
                    "IPC response frame length {} outside valid bounds (1..=1MB)",
                    len
                ));
            }

            let mut payload = vec![0u8; len];
            client
                .read_exact(&mut payload)
                .await
                .map_err(|e| format!("IPC read payload error: {}", e))?;

            let mut full_frame = Vec::with_capacity(4 + len);
            full_frame.extend_from_slice(&len_buf);
            full_frame.extend_from_slice(&payload);

            decode_frame::<IpcResponse>(&full_frame).map_err(|e| format!("IPC decode error: {}", e))
        };

        tokio::time::timeout(IPC_IO_TIMEOUT, io_future)
            .await
            .map_err(|_| "IPC request timed out after 5 seconds".to_string())?
    }

    /// Sends a mutating/control IPC request on the elevated administrator pipe.
    pub async fn send_ipc_request(&self, request: &IpcRequest) -> Result<IpcResponse, String> {
        self.send_ipc_on_pipe(BANDWIDTHX_IPC_PIPE_NAME, request)
            .await
    }

    /// Sends a read-only telemetry request on the unprivileged telemetry pipe,
    /// falling back to the admin pipe only when the caller already holds elevation.
    pub async fn send_readonly_request(&self, request: &IpcRequest) -> Result<IpcResponse, String> {
        match self
            .send_ipc_on_pipe(BANDWIDTHX_READONLY_PIPE_NAME, request)
            .await
        {
            Ok(resp) => Ok(resp),
            Err(_) if HardenedWfpEngine::is_admin() => {
                self.send_ipc_on_pipe(BANDWIDTHX_IPC_PIPE_NAME, request)
                    .await
            }
            Err(e) => Err(e),
        }
    }

    /// Probes whether the BandwidthX Windows Service is alive and answering IPC frames.
    pub async fn ping(&self) -> bool {
        matches!(
            tokio::time::timeout(
                Duration::from_millis(600),
                self.send_readonly_request(&IpcRequest::Ping),
            )
            .await,
            Ok(Ok(IpcResponse::Pong))
        )
    }

    /// Queries authoritative service status directly from the running service.
    pub async fn get_service_status(&self) -> ServiceStatus {
        let is_elevated = HardenedWfpEngine::is_admin();

        let res = tokio::time::timeout(
            Duration::from_millis(1000),
            self.send_readonly_request(&IpcRequest::GetStatus),
        )
        .await;

        if let Ok(Ok(IpcResponse::Status(mut status))) = res {
            status.is_elevated = is_elevated;
            return status;
        }

        // Service is offline: return accurate disconnected state without simulation
        ServiceStatus {
            is_running: false,
            is_elevated,
            is_service_connected: false,
            exclusive_mode_active: false,
            active_filter_count: 0,
            version: env!("CARGO_PKG_VERSION").to_string(),
        }
    }

    /// Queries authoritative Exclusive Mode state directly from the service.
    pub async fn get_exclusive_mode_state(&self) -> ExclusiveModeState {
        let res = tokio::time::timeout(
            Duration::from_millis(1000),
            self.send_readonly_request(&IpcRequest::GetExclusiveState),
        )
        .await;

        if let Ok(Ok(IpcResponse::ExclusiveState(state))) = res {
            return state;
        }

        ExclusiveModeState::default()
    }

    /// Commands the privileged service to enable Exclusive Mode.
    /// Rejects with an error if the service is offline (no silent fallback).
    pub async fn enable_exclusive_mode(
        &self,
        target_pid: u32,
        target_creation_time: u64,
        exe_path: &str,
        app_name: &str,
        exemptions: Vec<String>,
    ) -> Result<ExclusiveModeState, String> {
        let req = IpcRequest::EnableExclusiveMode {
            target_pid,
            target_creation_time,
            target_exe_path: exe_path.to_string(),
            target_app_name: app_name.to_string(),
            exemptions,
        };

        let response = self.send_ipc_request(&req).await.map_err(|e| {
            format!(
                "Failed to reach BandwidthX Service: {}. Please ensure BandwidthX Service is running.",
                e
            )
        })?;

        match response {
            IpcResponse::Ok { .. } => Ok(self.get_exclusive_mode_state().await),
            IpcResponse::Error { message, .. } => Err(message),
            _ => Err("Unexpected response from BandwidthX Service".to_string()),
        }
    }

    /// Commands the privileged service to disable Exclusive Mode.
    pub async fn disable_exclusive_mode(&self) -> Result<ExclusiveModeState, String> {
        let response = self
            .send_ipc_request(&IpcRequest::DisableExclusiveMode)
            .await
            .map_err(|e| format!("Failed to communicate with BandwidthX Service: {}", e))?;

        match response {
            IpcResponse::Ok { .. } => Ok(self.get_exclusive_mode_state().await),
            IpcResponse::Error { message, .. } => Err(message),
            _ => Err("Unexpected response from BandwidthX Service".to_string()),
        }
    }

    /// Commands the privileged service to block an application executable via WFP.
    pub async fn block_application(
        &self,
        exe_path: String,
        app_name: String,
    ) -> Result<(), String> {
        let rule = bandwidthx_common::NetworkRule {
            id: format!("block-{}", app_name),
            app_name,
            executable_path: exe_path,
            rule_type: bandwidthx_common::RuleType::Block,
            direction: bandwidthx_common::Direction::Both,
            limit_bytes_per_sec: None,
            enabled: true,
            created_at: chrono::Local::now().to_rfc3339(),
            updated_at: chrono::Local::now().to_rfc3339(),
        };

        let response = self
            .send_ipc_request(&IpcRequest::ApplyRule { rule })
            .await
            .map_err(|e| format!("Failed to apply WFP block rule via service: {}", e))?;

        match response {
            IpcResponse::Ok { .. } => Ok(()),
            IpcResponse::Error { message, .. } => Err(message),
            _ => Err("Unexpected response from BandwidthX Service".to_string()),
        }
    }

    /// Commands the privileged service to remove an active WFP rule for an executable path.
    pub async fn remove_rule(&self, exe_path: String) -> Result<bool, String> {
        self.remove_rule_with_id(String::new(), exe_path).await
    }

    /// Commands the privileged service to remove an active WFP rule by rule ID and executable path.
    pub async fn remove_rule_with_id(
        &self,
        rule_id: String,
        executable_path: String,
    ) -> Result<bool, String> {
        let req = IpcRequest::RemoveRule {
            rule_id,
            executable_path,
        };

        let response = self
            .send_ipc_request(&req)
            .await
            .map_err(|e| format!("Failed to remove WFP rule via service: {}", e))?;

        match response {
            IpcResponse::Ok { .. } => Ok(true),
            IpcResponse::Error { message, .. } => Err(message),
            _ => Err("Unexpected response from BandwidthX Service".to_string()),
        }
    }

    /// Queries per-PID TCP+UDP byte counters from the service ETW collector.
    /// Returns `None` when the service is offline or unreachable.
    pub async fn get_process_telemetry(&self) -> Option<(bool, Vec<PidByteCounter>)> {
        let res = tokio::time::timeout(
            Duration::from_millis(800),
            self.send_readonly_request(&IpcRequest::GetProcessTelemetry),
        )
        .await;

        if let Ok(Ok(IpcResponse::ProcessTelemetry {
            etw_active,
            counters,
        })) = res
        {
            Some((etw_active, counters))
        } else {
            None
        }
    }

    /// Triggers emergency restore via service if connected, and purges local WFP filters as a safety net when elevated.
    pub async fn emergency_restore(&self) -> Result<(), String> {
        let service_res = tokio::time::timeout(
            Duration::from_secs(3),
            self.send_ipc_request(&IpcRequest::EmergencyRestore),
        )
        .await;

        if HardenedWfpEngine::is_admin() {
            let local_engine = HardenedWfpEngine::new();
            local_engine.emergency_restore();
        }

        match service_res {
            Ok(Ok(IpcResponse::Ok { .. })) => Ok(()),
            Ok(Ok(IpcResponse::Error { message, .. })) => Err(message),
            _ if HardenedWfpEngine::is_admin() => Ok(()),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("Timed out waiting for BandwidthX Service emergency restore".to_string()),
            _ => Ok(()),
        }
    }
}
