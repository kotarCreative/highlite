//! Private capture processor for the portal's queued raw uploads.
//!
//! The processor is deliberately a separate service from the portal Worker,
//! Convex, the legacy relay, and the standalone CLI. It polls one
//! organization-pinned Convex queue, treats every uploaded ZIP as untrusted,
//! compiles with the canonical `highlite-compiler`, and publishes only selected
//! frame PNGs plus their captions/narration. A distinct bearer token protects
//! the small read surface.

pub mod archive;
pub mod artifacts;
pub mod asr;
pub mod config;
pub mod convex;
pub mod ephemeral;
pub mod ids;
pub mod instance;
pub mod orchestrator;
pub mod pipeline;
pub mod server;
pub mod session_context;

pub use archive::{ArchiveError, ArchiveLimits, ExtractedCapture, extract_capture};
pub use artifacts::{
    ArtifactError, ArtifactStore, PublicFrame, PublicRecording, RecordingFile, StoredFrame,
};
pub use config::{AsrConfig, Config, ConfigError, EphemeralConfig};
pub use convex::{ApiError, ConvexClient, Job, Outcome, OutcomeAck, ProcessorApi, RetryClass};
pub use ephemeral::{CompileResponse, EPHEMERAL_PATH, EphemeralService, FrameImage};
pub use instance::InstanceLock;
pub use orchestrator::{CycleStats, Processor, RunError};
pub use server::router;
pub use session_context::{
    SESSION_CONTEXT_SCHEMA_VERSION, SessionContext, SessionContextAction, SessionContextAnnotation,
    SessionContextEntry, SessionContextField, SessionContextNarration, SessionContextPage,
    SessionContextSubmit, SessionContextTarget, SessionContextValue,
};
