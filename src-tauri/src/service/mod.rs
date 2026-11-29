pub mod client;
pub mod manager;
pub use client::ServiceClient;
pub use manager::{ServiceSafetyClassification, WindowsServiceInfo, WindowsServiceManager};
