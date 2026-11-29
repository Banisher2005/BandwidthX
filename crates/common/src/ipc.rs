use serde::{de::DeserializeOwned, Serialize};
use std::io::{self, Error, ErrorKind};

/// Maximum allowed IPC frame size (1 MB) to prevent denial of service
pub const MAX_IPC_FRAME_SIZE: usize = 1024 * 1024;

/// Encodes a message into length-prefixed bytes (4-byte big-endian length + JSON)
pub fn encode_frame<T: Serialize>(msg: &T) -> io::Result<Vec<u8>> {
    let json_bytes = serde_json::to_vec(msg).map_err(|e| Error::new(ErrorKind::InvalidData, e))?;

    if json_bytes.len() > MAX_IPC_FRAME_SIZE {
        return Err(Error::new(
            ErrorKind::InvalidData,
            "Payload exceeds maximum frame size",
        ));
    }

    let len = json_bytes.len() as u32;
    let mut frame = Vec::with_capacity(4 + json_bytes.len());
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(&json_bytes);
    Ok(frame)
}

/// Decodes a length-prefixed frame from raw bytes
pub fn decode_frame<T: DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    if bytes.len() < 4 {
        return Err(Error::new(ErrorKind::UnexpectedEof, "Frame too short"));
    }
    let len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if bytes.len() < 4 + len {
        return Err(Error::new(ErrorKind::UnexpectedEof, "Incomplete frame"));
    }
    let payload = &bytes[4..4 + len];
    serde_json::from_slice(payload).map_err(|e| Error::new(ErrorKind::InvalidData, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{IpcRequest, IpcResponse, PidByteCounter};

    #[test]
    fn test_process_telemetry_ipc_roundtrip() {
        let req = IpcRequest::GetProcessTelemetry;
        let frame = encode_frame(&req).unwrap();
        let decoded: IpcRequest = decode_frame(&frame).unwrap();
        assert!(matches!(decoded, IpcRequest::GetProcessTelemetry));

        let resp = IpcResponse::ProcessTelemetry {
            etw_active: true,
            counters: vec![PidByteCounter {
                pid: 4242,
                rx_bytes: 1_048_576,
                tx_bytes: 262_144,
            }],
        };
        let rframe = encode_frame(&resp).unwrap();
        let rdecoded: IpcResponse = decode_frame(&rframe).unwrap();
        match rdecoded {
            IpcResponse::ProcessTelemetry {
                etw_active,
                counters,
            } => {
                assert!(etw_active);
                assert_eq!(counters.len(), 1);
                assert_eq!(counters[0].pid, 4242);
                assert_eq!(counters[0].rx_bytes, 1_048_576);
                assert_eq!(counters[0].tx_bytes, 262_144);
            }
            other => panic!("Unexpected response: {:?}", other),
        }
    }

    #[test]
    fn test_ipc_oversized_malformed_and_truncated_frames() {
        // 1. Oversized payload (> MAX_IPC_FRAME_SIZE) must fail encoding
        let huge = IpcResponse::Ok {
            message: "x".repeat(MAX_IPC_FRAME_SIZE + 64),
        };
        let enc_err = encode_frame(&huge).unwrap_err();
        assert_eq!(enc_err.kind(), ErrorKind::InvalidData);

        // 2. Truncated header (< 4 bytes) must return UnexpectedEof
        let short_err = decode_frame::<IpcRequest>(&[0, 0, 1]).unwrap_err();
        assert_eq!(short_err.kind(), ErrorKind::UnexpectedEof);

        // 3. Truncated body (declared length exceeds available bytes) must return UnexpectedEof
        let mut incomplete = Vec::new();
        incomplete.extend_from_slice(&64u32.to_be_bytes());
        incomplete.extend_from_slice(br#"{"type":"Ping"}"#);
        let inc_err = decode_frame::<IpcRequest>(&incomplete).unwrap_err();
        assert_eq!(inc_err.kind(), ErrorKind::UnexpectedEof);

        // 4. Malformed JSON payload must return InvalidData
        let bad_json = b"{not-valid-json";
        let mut bad_frame = Vec::new();
        bad_frame.extend_from_slice(&(bad_json.len() as u32).to_be_bytes());
        bad_frame.extend_from_slice(bad_json);
        let parse_err = decode_frame::<IpcRequest>(&bad_frame).unwrap_err();
        assert_eq!(parse_err.kind(), ErrorKind::InvalidData);
    }
}
