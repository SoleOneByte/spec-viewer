use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("工作区未打开")]
    WorkspaceNotOpen,

    #[error("路径不存在或不可访问: {0}")]
    PathNotFound(String),

    #[error("非法路径访问: {0}")]
    InvalidPath(String),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("配置序列化错误: {0}")]
    Serde(#[from] serde_json::Error),

    #[error("{0}")]
    Updater(String),
}

#[derive(Serialize)]
struct ErrorPayload {
    code: &'static str,
    message: String,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            AppError::WorkspaceNotOpen => "WORKSPACE_NOT_OPEN",
            AppError::PathNotFound(_) => "PATH_NOT_FOUND",
            AppError::InvalidPath(_) => "INVALID_PATH",
            AppError::Io(_) => "IO_ERROR",
            AppError::Serde(_) => "SERDE_ERROR",
            AppError::Updater(_) => "UPDATER_ERROR",
        };
        ErrorPayload {
            code,
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}
