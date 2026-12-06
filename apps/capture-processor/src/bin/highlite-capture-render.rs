use std::error::Error;

use capture_processor::{EphemeralConfig, EphemeralService};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        // Configuration errors name fields only; they never include a token or
        // capture content.
        eprintln!("capture-render: {error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    let config = EphemeralConfig::from_env()?;
    let bind = config.bind;
    let app = EphemeralService::new(config).router();

    let listener = TcpListener::bind(bind).await?;
    eprintln!("capture render listening on {bind}");
    axum::serve(listener, app).await?;
    Ok(())
}
