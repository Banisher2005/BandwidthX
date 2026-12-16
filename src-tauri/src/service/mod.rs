pub mod client;
pub mod manager;
pub use client::ServiceClient;
pub use manager::{
    install_or_start_bandwidthx_service, ServiceSafetyClassification, WindowsServiceInfo,
    WindowsServiceManager,
};
