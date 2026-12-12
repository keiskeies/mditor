use serde::Serialize;

/// Stable application error surfaced to the web layer as {code,msg}.
/// See design doc §7.2 / Appendix C.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{msg}")]
    NotFound { msg: String },
    #[error("{msg}")]
    Permission { msg: String },
    #[error("{msg}")]
    TooLarge { msg: String },
    #[error("{msg}")]
    InvalidPath { msg: String },
    #[error("{msg}")]
    Io { msg: String },
    #[error("{msg}")]
    #[allow(dead_code)]
    Cancelled { msg: String },
    #[error("{msg}")]
    BinaryFile { msg: String },
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::NotFound { .. } => "NotFound",
            AppError::Permission { .. } => "Permission",
            AppError::TooLarge { .. } => "TooLarge",
            AppError::InvalidPath { .. } => "InvalidPath",
            AppError::Io { .. } => "Io",
            AppError::Cancelled { .. } => "Cancelled",
            AppError::BinaryFile { .. } => "BinaryFile",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("msg", &self.to_string())?;
        s.end()
    }
}

pub type R<T> = Result<T, AppError>;

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        let kind = e.kind();
        let msg = e.to_string();
        if kind == std::io::ErrorKind::NotFound {
            AppError::NotFound { msg }
        } else if kind == std::io::ErrorKind::PermissionDenied {
            AppError::Permission { msg }
        } else {
            AppError::Io { msg }
        }
    }
}
